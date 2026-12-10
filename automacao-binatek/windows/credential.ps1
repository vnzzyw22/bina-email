param([Parameter(Mandatory=$true)][ValidateSet('Read','Write')][string]$Action)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$root = Join-Path $env:LOCALAPPDATA 'Binatek\Agente'
$path = Join-Path $root 'credencial.dpapi'
$encoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $encoding
[Console]::OutputEncoding = $encoding
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Action -eq 'Read') {
    $protected = [IO.File]::ReadAllBytes($path)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($protected, $null, $scope)
    try { [Console]::Write($encoding.GetString($plain)) }
    finally { [Array]::Clear($plain, 0, $plain.Length) }
} else {
    $plain = $encoding.GetBytes([Console]::In.ReadToEnd())
    try {
        $protected = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, $scope)
        $temporary = Join-Path $root ('credencial-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::WriteAllBytes($temporary, $protected)
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temporary, $path, $null) }
        else { [IO.File]::Move($temporary, $path) }
    } finally { [Array]::Clear($plain, 0, $plain.Length) }
}
