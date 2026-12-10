param([string]$Mode)
$scenario = $env:BINATEK_MOCK_OUTLOOK | ConvertFrom-Json

function New-MockMail {
    $property = [pscustomobject]@{ Value = '' }
    $properties = [pscustomobject]@{ Marker = $property }
    $properties | Add-Member ScriptMethod Add { $this.Marker }
    $properties | Add-Member ScriptMethod Find {
        if ($this.Marker.Value) { $this.Marker }
    }
    $message = [pscustomobject]@{
        Class = 43; Sent = $false; BodyFormat = 0; InternetCodepage = 0; To = ''; SubjectValue = ''; BodyValue = ''
        IgnoreSubject = $scenario.ignoreSubject; ClearSubjectOnBody = $scenario.clearSubjectOnBody; SavedSubject = ''
        EntryID = ''; UserProperties = $properties; Assigned = $null
        ExtraRecipient = $scenario.extraRecipient; WrongRecipient = $scenario.wrongRecipient
        AlterBody = $scenario.alterBody; NoSmtpProperty = $scenario.noSmtpProperty
    }
    # Recipients and plain-text body are derived from what was stored, like Outlook does on reopening.
    $message | Add-Member ScriptProperty Recipients {
        $addresses = @(([string]$this.To).Split(';') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if ($this.ExtraRecipient) { $addresses += 'copia@example.invalid' }
        if ($this.WrongRecipient) { $addresses = @('outro@example.invalid') }
        $noSmtp = $this.NoSmtpProperty
        $list = @($addresses | ForEach-Object {
            $accessor = [pscustomobject]@{ Smtp = $_; Fail = $noSmtp }
            $accessor | Add-Member ScriptMethod GetProperty {
                param($name)
                if ($this.Fail) { throw 'Propriedade indisponível.' }
                $this.Smtp
            }
            [pscustomobject]@{ Type = 1; Address = $_; PropertyAccessor = $accessor }
        })
        $recipients = [pscustomobject]@{ List = $list; Count = $list.Count }
        $recipients | Add-Member ScriptMethod Item { param($index) $this.List[$index - 1] }
        $recipients
    }
    $message | Add-Member ScriptProperty Body {
        if ($this.AlterBody) { return 'Corpo editado manualmente' }
        $text = ([string]$this.BodyValue) -replace '<[^>]*>', ' '
        [Net.WebUtility]::HtmlDecode($text)
    }
    $message | Add-Member ScriptProperty Subject { $this.SubjectValue } {
        param($value)
        if (-not $this.IgnoreSubject) { $this.SubjectValue = $value }
    }
    $message | Add-Member ScriptProperty HTMLBody { $this.BodyValue } {
        param($value)
        $this.BodyValue = $value
        if ($this.ClearSubjectOnBody) { $this.SubjectValue = '' }
    }
    $message | Add-Member ScriptProperty SendUsingAccount { $this.Assigned } {
        param($value)
        if ($value.Reject) { throw 'Conta rejeitada pelo Outlook simulado.' }
        $this.Assigned = $value
    }
    $message | Add-Member ScriptMethod Save {
        if ($null -eq $this.SendUsingAccount) { throw 'Save chamado sem SendUsingAccount.' }
        if ([string]::IsNullOrWhiteSpace($this.Subject)) { throw 'Save chamado sem assunto.' }
        $this.SavedSubject = $this.Subject
        $this.EntryID = 'mock:' + $this.SendUsingAccount.SmtpAddress
    }
    return $message
}

function New-MockStore($storeId, $folderId) {
    $items = [pscustomobject]@{ NewMail = (New-MockMail); Existing = @() }
    $items | Add-Member ScriptMethod GetFirst { $this.Existing | Select-Object -First 1 }
    $items | Add-Member ScriptMethod GetNext { $null }
    $items | Add-Member ScriptMethod Add { $this.NewMail }
    $folder = [pscustomobject]@{ Name = 'Rascunhos'; StoreID = $storeId; EntryID = $folderId; Items = $items }
    $store = [pscustomobject]@{ StoreID = $storeId; Folder = $folder }
    $store | Add-Member ScriptMethod GetDefaultFolder { $this.Folder }
    return $store
}

$preferredStore = New-MockStore 'store-commercial' 'folder-commercial'
if ($scenario.missingPreferredDrafts) { $preferredStore.Folder = $null }
$defaultStore = New-MockStore 'store-default' 'folder-default'
$otherStore = New-MockStore 'store-other' 'folder-other'
$preferredAccount = [pscustomobject]@{ SmtpAddress = 'comercial@binatek.com.br'; Reject = $scenario.rejectPreferred; DeliveryStore = $preferredStore }
$defaultAccount = [pscustomobject]@{ SmtpAddress = 'padrao@example.invalid'; Reject = $scenario.rejectDefault; DeliveryStore = $defaultStore }
$otherAccount = [pscustomobject]@{ SmtpAddress = 'outra@example.invalid'; Reject = $false; DeliveryStore = $otherStore }
$configured = @($otherAccount, $defaultAccount)
if ($scenario.hasPreferred) { $configured += $preferredAccount }
if ($scenario.singleAccount) { $configured = @($defaultAccount) }
$accounts = [pscustomobject]@{ Configured = $configured; Count = $configured.Count }
$accounts | Add-Member ScriptMethod Item { param($index) $this.Configured[$index - 1] }
if ($scenario.existingKey) {
    $existing = New-MockMail
    $existing.EntryID = 'mock:existing'
    # Mirrors the default test message unless a scenario edits it after creation.
    $existing.To = 'contato@example.invalid'
    $existing.HTMLBody = '<p>Teste</p>'
    $existing.Subject = if ($scenario.editedExistingSubject) { 'Assunto editado após a criação' } else { 'Teste' }
    if ($scenario.blankExistingSubject) { $existing.Subject = '' }
    $existing.UserProperties.Marker.Value = $scenario.existingKey
    $existing.SendUsingAccount = if ($scenario.wrongExistingAccount) { $otherAccount } else { $preferredAccount }
    $defaultStore.Folder.Items.Existing = @($existing)
}
$profile = if ($scenario.profile) { $scenario.profile } else { 'Mock' }
$session = [pscustomobject]@{
    Accounts = $accounts; CurrentProfileName = $profile; DefaultFolder = $defaultStore.Folder
    PreferredStore = $preferredStore; DefaultStore = $defaultStore; ForgetAccount = $scenario.forgetAfterSave
    ForgetSubject = $scenario.blankAfterSave; AlterSubject = $scenario.changeSubjectAfterSave
}
$session | Add-Member ScriptMethod GetDefaultFolder { $this.DefaultFolder }
$session | Add-Member ScriptMethod GetItemFromID {
    param($id, $storeId)
    $store = if ($storeId -eq 'store-commercial') { $this.PreferredStore } else { $this.DefaultStore }
    $item = $store.Folder.Items.NewMail
    if ($item.EntryID -ne $id) { return $null }
    if ($this.ForgetAccount) { $item.Assigned = $null }
    $item.SubjectValue = $item.SavedSubject
    if ($this.ForgetSubject) { $item.SubjectValue = '' }
    if ($this.AlterSubject) { $item.SubjectValue = 'Assunto alterado no armazenamento' }
    return $item
}
$implicitAccount = if ($scenario.hasExplicitDefault) { $defaultAccount }
$mockApplication = [pscustomobject]@{ Version = 'mock'; Session = $session; ImplicitAccount = $implicitAccount }
$mockApplication | Add-Member ScriptMethod CreateItem { [pscustomobject]@{ SendUsingAccount = $this.ImplicitAccount } }

function New-Object {
    param([string]$ComObject)
    if ($ComObject -ne 'Outlook.Application') { throw 'Unexpected COM object' }
    return $mockApplication
}

# Exercise real mutex behavior without using the same mutex as a live Outlook operation.
$scriptPath = Join-Path $PSScriptRoot '../src/outlook.ps1'
$mockMutex = if ($scenario.mutexName) { $scenario.mutexName } else { 'Local\BinatekOutlookMock' }
$scriptSource = [IO.File]::ReadAllText($scriptPath).Replace('Local\BinatekRascunhosOutlook', $mockMutex)
& ([scriptblock]::Create($scriptSource)) $Mode
exit $LASTEXITCODE
