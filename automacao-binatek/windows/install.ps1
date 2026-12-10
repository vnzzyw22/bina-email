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

function Set-Pairing($node) {
    $base = Read-Host 'Endereco do painel [https://bina-email.vercel.app]'
    if (-not $base) { $base = 'https://bina-email.vercel.app' }
    $account = Read-Host 'Endereco da conta comercial no Outlook classico'
    $test = Read-Host 'Usar o agente apenas com enderecos ficticios .invalid? [s/N]'
    $mode = if ($test -eq 's') { 'test' } else { 'campaign' }
    # A assinatura "Bina" esta fixa no modelo Gmail e o site publicado nao usa banner configuravel:
    # o agente usa os modelos como estao, com a mesma impressao digital da previa.
    $signature = ''
    $banner = ''
    $secret = Read-Host 'Codigo de pareamento do painel' -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $node
    $start.Arguments = '"' + (Join-Path $application 'src\agent-cli.mjs') + '" pair'
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    try {
        $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        $payload = @{ base=$base; account=$account; code=$value; mode=$mode; signature=$signature; banner=$banner } | ConvertTo-Json -Compress
        $process = [Diagnostics.Process]::Start($start)
        $bytes = $utf8.GetBytes($payload)
        $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $process.StandardInput.Close()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw 'Confira o endereco, o codigo e a configuracao comercial. Gere outro codigo se necessario.' }
    } finally {
        if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

try {
    if ($Action -eq 'Stop') { Stop-Binatek; exit 0 }
    if ($Action -eq 'Start') { Start-ScheduledTask -TaskName $taskName; exit 0 }
    $node = Get-NodeRuntime
    if (-not $node -and $Action -eq 'Install') {
        if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw 'O App Installer (winget) ou Node.js LTS precisa ser disponibilizado pela TI.' }
        & winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements
        $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
        $node = Get-NodeRuntime
    }
    if (-not $node) { throw 'Node.js LTS com npm (22.13 ou superior) e necessario.' }
    Stop-Binatek
    if ($Action -eq 'Pair') {
        if (-not (Test-Path -LiteralPath (Join-Path $application 'src\agent-cli.mjs'))) { throw 'Instale o agente primeiro.' }
        Set-Pairing $node
        Start-ScheduledTask -TaskName $taskName
        exit 0
    }
    if (-not [type]::GetTypeFromProgID('Outlook.Application')) { throw 'Instale o Outlook classico e abra o perfil da Juliana antes de continuar.' }
    New-Item -ItemType Directory -Force -Path $application | Out-Null
    foreach ($part in @('src','templates','windows')) {
        $target = Join-Path $application $part
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Get-ChildItem -LiteralPath (Join-Path $project $part) -File | ForEach-Object {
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
    if (-not (Test-Path -LiteralPath (Join-Path $suite 'credencial.dpapi'))) { Set-Pairing $node }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $runner = Join-Path $application 'windows\run-agent.vbs'
    $agentScript = Join-Path $application 'src\agent-cli.mjs'
    $entry = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('"' + $runner + '" "' + $node + '" "' + $agentScript + '"') -WorkingDirectory $application
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $registration = @{ TaskName=$taskName; Action=$entry; Principal=$principal; Settings=$settings; Force=$true }
    if ((Read-Host 'Iniciar automaticamente com a sessao deste usuario? [s/N]') -eq 's') {
        $registration.Trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    }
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
    Write-Host 'Agente iniciado. Confira o notebook e a conta no painel da Binatek.'
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
