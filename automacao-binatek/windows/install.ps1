param([ValidateSet('Install','Pair','Start','Stop')][string]$Action = 'Install')
$ErrorActionPreference = 'Stop'
$suite = Join-Path $env:LOCALAPPDATA 'Binatek\Agente'
$application = Join-Path $suite 'app'
$project = Split-Path -Parent $PSScriptRoot
$taskName = 'Binatek Outlook - ' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Get-NodeRuntime {
    $known = @()
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCommand) { $known += $nodeCommand.Source }
    $known += (Join-Path $env:ProgramFiles 'nodejs\node.exe')
    if (${env:ProgramFiles(x86)}) { $known += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe') }
    foreach ($candidate in $known) {
        if ((Test-Path -LiteralPath $candidate) -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $candidate) 'npm.cmd'))) {
            $version = (& $candidate --version).TrimStart('v')
            if ([version]$version -ge [version]'22.13.0') { return $candidate }
        }
    }
}

function Stop-Binatek {
    if (-not (Test-Path -LiteralPath $suite)) { return }
    $registered = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($registered -and $registered.State -eq 'Running') {
        [IO.File]::WriteAllText((Join-Path $suite 'stop'), '')
        Write-Host 'Encerrando o agente. O rascunho em processamento pode terminar.'
        for ($index = 0; $index -lt 100; $index++) {
            if ((Get-ScheduledTask -TaskName $taskName).State -ne 'Running') { return }
            Start-Sleep -Seconds 1
        }
        throw 'O agente ainda esta encerrando. Aguarde e tente novamente.'
    }
}

$defaultBase = 'https://bina-email.vercel.app/'
$credentialFile = Join-Path $suite 'credencial.dpapi'

function Read-JsonFile($path) {
    if (Test-Path -LiteralPath $path) { return (Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json) }
}

# Conta comercial: a padrao do pacote, se existir no Outlook; senao a unica conta; senao a Juliana escolhe pelo numero.
function Get-CommercialAccount {
    $preferred = ''
    $defaults = Read-JsonFile (Join-Path $PSScriptRoot 'padrao.json')
    if ($defaults -and $defaults.account) { $preferred = ([string]$defaults.account).Trim().ToLower() }
    $list = @()
    try {
        $outlook = New-Object -ComObject Outlook.Application
        foreach ($item in $outlook.Session.Accounts) {
            $address = ([string]$item.SmtpAddress).Trim().ToLower()
            if ($address -match '^[^@\s]+@[^@\s]+\.[^@\s]+$' -and $list -notcontains $address) { $list += $address }
        }
    } catch { throw 'Nao foi possivel abrir o Outlook classico. Abra o Outlook com a conta comercial e execute o instalador de novo.' }
    if ($preferred -and ($list -contains $preferred)) { return $preferred }
    if ($list.Count -eq 1) { return $list[0] }
    if ($list.Count -eq 0) { throw 'Nenhuma conta de e-mail encontrada no Outlook classico. Configure a conta comercial e execute o instalador de novo.' }
    Write-Host 'Contas encontradas no Outlook:'
    for ($index = 0; $index -lt $list.Count; $index++) { Write-Host ('  {0}. {1}' -f ($index + 1), $list[$index]) }
    $choice = 0
    if (-not [int]::TryParse((Read-Host 'Digite o numero da conta comercial'), [ref]$choice) -or $choice -lt 1 -or $choice -gt $list.Count) {
        throw 'Opcao invalida. Execute o instalador de novo.'
    }
    return $list[$choice - 1]
}

# Troca o codigo de uso unico pela credencial do agente e a guarda com DPAPI no escopo do usuario (mesmo formato lido pelo agente).
function Invoke-Pairing([string]$base, [string]$code) {
    if ($base -notmatch '^https://[A-Za-z0-9.-]+/?$') { throw 'Endereco do painel invalido no instalador.' }
    $base = $base.TrimEnd('/') + '/'
    $code = $code.Trim().ToLower()
    if ($code -notmatch '^[a-f0-9]{32}$') { throw 'Codigo de autorizacao invalido. Baixe um novo instalador no site.' }
    $account = Get-CommercialAccount
    Write-Host ('Conta comercial: ' + $account)
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try {
        $paired = Invoke-RestMethod -Method Post -Uri ($base + 'api/agent') -ContentType 'application/json' -TimeoutSec 30 `
            -Body (@{ action = 'pair'; code = $code } | ConvertTo-Json -Compress)
    } catch {
        throw 'O site recusou a autorizacao (instalador ja usado ou com mais de 30 minutos) ou esta inacessivel. Baixe um novo instalador no site e execute de novo.'
    }
    if ([string]$paired.id -notmatch '^[a-f0-9-]{36}$' -or [string]$paired.token -notmatch '^[A-Za-z0-9_-]{43}$') { throw 'O site nao devolveu uma credencial valida.' }
    New-Item -ItemType Directory -Force -Path $suite | Out-Null
    Add-Type -AssemblyName System.Security
    $json = @{ base = $base; account = $account; mode = 'campaign'; id = [string]$paired.id; token = [string]$paired.token } | ConvertTo-Json -Compress
    $plain = (New-Object System.Text.UTF8Encoding($false)).GetBytes($json)
    try {
        $protected = [Security.Cryptography.ProtectedData]::Protect($plain, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        [IO.File]::WriteAllBytes($credentialFile, $protected)
    } finally { [Array]::Clear($plain, 0, $plain.Length) }
}

function Get-CodeMark([string]$code) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($code.Trim().ToLower())))) -replace '-', '' }
    finally { $sha.Dispose() }
}

try {
    if ($Action -eq 'Stop') { Stop-Binatek; exit 0 }
    if ($Action -eq 'Start') { Start-ScheduledTask -TaskName $taskName; exit 0 }
    if (-not [type]::GetTypeFromProgID('Outlook.Application')) { throw 'Instale o Outlook classico e abra o perfil da Juliana antes de continuar.' }
    Stop-Binatek
    if ($Action -eq 'Pair') {
        if (-not (Test-Path -LiteralPath (Join-Path $application 'src\agent-cli.mjs'))) { throw 'Instale o agente primeiro.' }
        Write-Host 'No site, clique em "Baixar instalador do notebook" e copie o codigo exibido.'
        Invoke-Pairing $defaultBase (Read-Host 'Codigo exibido no site')
        Start-ScheduledTask -TaskName $taskName
        Write-Host 'Notebook pareado. Clique em Verificar conexao no site.' -ForegroundColor Green
        exit 0
    }
    # O instalador baixado do site traz o codigo embutido. O pareamento vem antes da instalacao do Node,
    # para o codigo nao vencer durante o download. Cada codigo e usado uma unica vez.
    $pairing = Read-JsonFile (Join-Path $PSScriptRoot 'pareamento.json')
    if ($pairing -and $pairing.code) {
        $usedFile = Join-Path $suite 'pareamento-usado'
        $mark = Get-CodeMark ([string]$pairing.code)
        $used = (Test-Path -LiteralPath $usedFile) -and ((Get-Content -LiteralPath $usedFile -Raw).Trim() -eq $mark)
        if (-not $used) {
            Write-Host 'Autorizando este notebook no site...'
            Invoke-Pairing ([string]$pairing.base) ([string]$pairing.code)
            Set-Content -LiteralPath $usedFile -Value $mark -Encoding ASCII
        }
    }
    $node = Get-NodeRuntime
    if (-not $node -and $Action -eq 'Install') {
        if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw 'O App Installer (winget) ou Node.js LTS precisa ser disponibilizado pela TI.' }
        & winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements
        $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
        $node = Get-NodeRuntime
    }
    if (-not $node) { throw 'Node.js LTS com npm (22.13 ou superior) e necessario.' }
    New-Item -ItemType Directory -Force -Path $application | Out-Null
    foreach ($part in @('src','templates','windows')) {
        $target = Join-Path $application $part
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Get-ChildItem -LiteralPath (Join-Path $project $part) -File | Where-Object { $_.Name -ne 'pareamento.json' } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $target $_.Name) -Force
        }
    }
    foreach ($part in @('package.json','package-lock.json')) {
        Copy-Item -LiteralPath (Join-Path $project $part) -Destination (Join-Path $application $part) -Force
    }
    # Remove a marca de arquivo baixado da cópia instalada, para o wscript e o PowerShell não exibirem avisos ocultos.
    Get-ChildItem -LiteralPath $application -Recurse -File | Unblock-File
    $env:Path = (Split-Path -Parent $node) + ';' + $env:Path
    $npm = Join-Path (Split-Path -Parent $node) 'npm.cmd'
    & $npm --prefix $application ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao instalar as dependencias.' }
    if (-not (Test-Path -LiteralPath $credentialFile)) {
        Write-Host 'Este pacote nao traz autorizacao. No site, clique em "Baixar instalador do notebook" e copie o codigo exibido.'
        Invoke-Pairing $defaultBase (Read-Host 'Codigo exibido no site')
    }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $runner = Join-Path $application 'windows\run-agent.vbs'
    $agentScript = Join-Path $application 'src\agent-cli.mjs'
    $entry = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('"' + $runner + '" "' + $node + '" "' + $agentScript + '"') -WorkingDirectory $application
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    # O agente sempre inicia com a sessao da Juliana: ela nao precisa liga-lo a cada dia.
    $registration = @{ TaskName=$taskName; Action=$entry; Principal=$principal; Settings=$settings; Force=$true
        Trigger = (New-ScheduledTaskTrigger -AtLogOn -User $user) }
    Register-ScheduledTask @registration | Out-Null
    $desktop = [Environment]::GetFolderPath('Desktop')
    $shell = New-Object -ComObject WScript.Shell
    foreach ($entry in @{ Start='Iniciar Agente Binatek'; Stop='Encerrar Agente Binatek'; Pair='Parear Agente Binatek' }.GetEnumerator()) {
        $shortcut = $shell.CreateShortcut((Join-Path $desktop ($entry.Value + '.lnk')))
        $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $application 'windows\install.ps1') + '" -Action ' + $entry.Key
        $shortcut.Save()
    }
    Start-ScheduledTask -TaskName $taskName
    Write-Host 'Pronto! Agente instalado e iniciado. Volte ao site e clique em Verificar conexao.' -ForegroundColor Green
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
