param([ValidateSet('probe', 'draft', 'verify')][string]$Mode)
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

function Release-Com($object) {
    if ($null -ne $object -and [Runtime.InteropServices.Marshal]::IsComObject($object)) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($object)
    }
}

function Assert-MailAccount($mail, $identity) {
    $assigned = $null
    $assignedStore = $null
    try {
        $assigned = $mail.SendUsingAccount
        if ($null -ne $assigned) { $assignedStore = $assigned.DeliveryStore }
        if ($null -eq $assignedStore -or ([string]$assigned.SmtpAddress).Trim() -ne $identity.email -or
            $assignedStore.StoreID -cne $identity.storeId) {
            throw "O Outlook não confirmou a conta $($identity.email) em SendUsingAccount."
        }
    } finally {
        Release-Com $assignedStore
        Release-Com $assigned
    }
}

function Set-MailAccount($mail, $account, $identity) {
    if ([Runtime.InteropServices.Marshal]::IsComObject($mail)) {
        # The Windows PowerShell COM adapter can fail to assign object-valued properties.
        [void]$mail.GetType().InvokeMember('SendUsingAccount', 'SetProperty', $null, $mail, [object[]]@($account))
    } else {
        $mail.SendUsingAccount = $account
    }
    Assert-MailAccount $mail $identity
}

function Find-Account($accounts, [string]$email) {
    $found = $null
    try {
        for ($i = 1; $i -le $accounts.Count; $i++) {
            $item = $accounts.Item($i)
            try {
                if (([string]$item.SmtpAddress).Trim() -ne $email) { continue }
                if ($null -ne $found) { throw "Há mais de uma conta com o endereço $email neste perfil." }
                $found = $item
                $item = $null
            } finally {
                Release-Com $item
            }
        }
    } catch {
        Release-Com $found
        throw
    }
    return $found
}

function Get-AccountContext($session, $account) {
    $store = $null
    $folder = $null
    try {
        $email = ([string]$account.SmtpAddress).Trim().ToLowerInvariant()
        if (-not $email -or -not $session.CurrentProfileName) { throw 'O Outlook não confirmou o endereço ou o perfil da conta.' }
        $store = $account.DeliveryStore
        if ($null -eq $store) { throw 'A conta não tem um repositório de mensagens acessível.' }
        $folder = $store.GetDefaultFolder(16) # olFolderDrafts
        if ($null -eq $folder -or -not $store.StoreID -or -not $folder.EntryID) {
            throw 'O Outlook não confirmou a pasta Rascunhos da conta.'
        }
        return @{
            folder = $folder
            identity = @{
                email = $email; profile = $session.CurrentProfileName
                storeId = $store.StoreID; folderId = $folder.EntryID
            }
        }
    } catch {
        Release-Com $folder
        throw
    } finally {
        Release-Com $store
    }
}

function Test-AccountSelection($session, $account) {
    $context = Get-AccountContext $session $account
    $items = $null
    $mail = $null
    try {
        $items = $context.folder.Items
        $mail = $items.Add('IPM.Note')
        Set-MailAccount $mail $account $context.identity
        return @{ folder = $context.folder.Name; identity = $context.identity }
    } finally {
        Release-Com $mail
        Release-Com $items
        Release-Com $context.folder
    }
}

function Select-Account($app, $session, $accounts, $options) {
    $preferred = [string]$options.preferred
    $reason = ''
    $account = $null
    if ($preferred) {
        try {
            $reason = "Conta preferencial indisponível ($preferred)."
            $account = Find-Account $accounts $preferred
            if ($null -ne $account) {
                $selected = Test-AccountSelection $session $account
                $selected.identity.message = "Conta selecionada: $($selected.identity.email)"
                $selected.identity.isFallback = $false
                return $selected
            }
        } catch {
            $reason = "Falha ao selecionar a conta preferencial ($preferred)."
            if (-not $options.fallback) { throw "$reason Fallback desabilitado. $($_.Exception.Message)" }
        } finally {
            Release-Com $account
        }
    }
    if (-not $options.fallback) {
        if (-not $reason) { $reason = 'OUTLOOK_PREFERRED_ACCOUNT não está definida.' }
        throw "$reason Fallback desabilitado."
    }

    $defaultMail = $null
    $account = $null
    try {
        try {
            $defaultMail = $app.CreateItem(0) # olMailItem
            $account = $defaultMail.SendUsingAccount
            # Outlook can leave the default implicit. A single account is unambiguous.
            if ($null -eq $account -and $accounts.Count -eq 1) { $account = $accounts.Item(1) }
            if ($null -eq $account -or -not ([string]$account.SmtpAddress).Trim()) {
                throw 'O perfil não retornou um endereço SMTP padrão inequívoco.'
            }
            # Draft operations must be able to resolve the very same SMTP uniquely.
            $resolved = Find-Account $accounts ([string]$account.SmtpAddress).Trim()
            if ($null -eq $resolved) { throw 'A conta padrão não consta na coleção de contas do perfil.' }
            Release-Com $resolved
        } catch {
            throw "$reason Não foi possível identificar a conta padrão do Outlook. $($_.Exception.Message)".Trim()
        }
        try {
            $selected = Test-AccountSelection $session $account
        } catch {
            throw "$reason Não foi possível usar a conta padrão do Outlook. $($_.Exception.Message)".Trim()
        }
        $email = $selected.identity.email
        $selected.identity.message = if ($reason) { "$reason Utilizando a conta padrão: $email" } else { "Conta padrão selecionada: $email" }
        $selected.identity.isFallback = $true
        return $selected
    } finally {
        Release-Com $account
        Release-Com $defaultMail
    }
}

function Get-DraftKey($mail) {
    $properties = $null
    $marker = $null
    try {
        $properties = $mail.UserProperties
        $marker = $properties.Find('BinatekDraftKey', $true)
        return $marker.Value
    } finally {
        Release-Com $marker
        Release-Com $properties
    }
}

function Assert-DraftContent($item, $data) {
    # Reads back what Outlook actually stored. Any divergence leaves the draft unconfirmed.
    $recipients = $null
    $recipient = $null
    $accessor = $null
    try {
        $recipients = $item.Recipients
        if ($null -eq $recipients -or $recipients.Count -ne 1) {
            throw 'O rascunho não tem exatamente um destinatário. Confira o item antes de retomar.'
        }
        $recipient = $recipients.Item(1)
        if ($recipient.Type -ne 1) { throw 'O destinatário do rascunho não está no campo Para.' } # olTo
        $readSmtp = {
            $value = ''
            try {
                $accessor = $recipient.PropertyAccessor
                $value = [string]$accessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x39FE001E') # PR_SMTP_ADDRESS
            } catch {
                $value = ''
            } finally {
                Release-Com $accessor
            }
            if (-not $value -and ([string]$recipient.Address).Contains('@')) { $value = [string]$recipient.Address }
            $value.Trim()
        }
        $smtp = & $readSmtp
        if (-not $smtp) {
            # Logo após o Save o Outlook pode ainda não ter resolvido o destinatário (endereço vazio).
            try { [void]$recipient.Resolve() } catch {}
            $smtp = & $readSmtp
        }
        if (-not $smtp) {
            # Ainda sem resolução: aceita somente se o Para e o nome gravados são exatamente o endereço da planilha.
            if (([string]$item.To).Trim() -ine $data.email -or ([string]$recipient.Name).Trim() -ine $data.email) {
                throw 'O destinatário efetivo do rascunho difere do contato da planilha.'
            }
        } elseif ($smtp -ine $data.email) {
            throw 'O destinatário efetivo do rascunho difere do contato da planilha.'
        }
        if ([string]::IsNullOrWhiteSpace($item.Subject) -or $item.Subject -cne $data.subject) {
            throw 'O rascunho está sem assunto ou com assunto diferente do modelo. Confira o item antes de retomar.'
        }
        $body = ([string]$item.Body) -replace '[\s ]+', ' '
        if (-not $body.Contains($data.expected.greeting)) {
            throw 'A saudação personalizada do rascunho difere da esperada. Confira o item antes de retomar.'
        }
        $html = ([string]$item.HTMLBody).Replace('&amp;', '&')
        foreach ($link in $data.expected.links) {
            if (-not $html.Contains($link)) { throw 'O corpo do rascunho não contém todos os links e imagens do modelo.' }
        }
    } finally {
        Release-Com $accessor
        Release-Com $recipient
        Release-Com $recipients
    }
}

function Find-Draft($folder, $data, $identity) {
    $items = $folder.Items
    try {
        $candidate = $items.GetFirst()
        while ($null -ne $candidate) {
            try {
                if ($candidate.Class -eq 43) { # olMail
                    $key = Get-DraftKey $candidate
                    if ($key -ceq $data.key -or ($data.legacyKey -and $key -ceq $data.legacyKey)) {
                        if (-not $candidate.EntryID -or $candidate.Sent) { throw 'O item localizado não é um rascunho confirmado.' }
                        # Keep the EntryID traceable even when the content check below fails.
                        Set-Variable -Name entryId -Value ([string]$candidate.EntryID) -Scope 1
                        Assert-MailAccount $candidate $identity
                        Assert-DraftContent $candidate $data
                        return @{ entryId = [string]$candidate.EntryID; subject = [string]$candidate.Subject }
                    }
                }
            } finally {
                Release-Com $candidate
            }
            $candidate = $items.GetNext()
        }
    } finally {
        Release-Com $items
    }
}

$data = $null
$app = $null
$session = $null
$accounts = $null
$account = $null
$folder = $null
$legacyFolder = $null
$items = $null
$properties = $null
$marker = $null
$mail = $null
$saved = $null
$entryId = $null
$mutex = $null
$hasLock = $false
$stage = 'validar entrada'

try {
    $data = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($data.executionMode -cnotin @('test', 'campaign') -or ($Mode -eq 'verify' -and $data.executionMode -ne 'test')) {
        throw 'Modo de operação inválido.'
    }
    if ($Mode -eq 'probe') {
        if ($data.fallback -isnot [bool]) { throw 'Configuração de fallback inválida.' }
    } else {
        # Validate a single SMTP recipient. Never let Outlook interpret separators as a list.
        $atom = '[A-Za-z0-9!#$%&''*+/=?^_\x60{|}~-]'
        $address = '\A' + $atom + '+(?:\.' + $atom + '+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?)\z'
        if ($data.key -cnotmatch '\A[0-9a-f]{64}\z' -or
            ($data.legacyKey -and ($data.executionMode -ne 'test' -or $data.legacyKey -cnotmatch '\A[0-9a-f]{64}\z')) -or
            $data.email -notmatch $address -or $data.email.Length -gt 254 -or $data.email.IndexOf('@') -gt 64 -or
            ($data.executionMode -eq 'test' -and $data.email -notmatch '\.invalid\z') -or
            ($data.executionMode -eq 'campaign' -and $data.email -match '\.invalid\z') -or
            [string]::IsNullOrWhiteSpace($data.html)) {
            throw 'Destinatário ou dados da mensagem inválidos para o modo selecionado.'
        }
        if ($data.subject -isnot [string] -or [string]::IsNullOrWhiteSpace($data.subject) -or $data.subject -match '[\x00-\x1f\x7f]') {
            throw 'O modelo precisa de um assunto válido antes de criar o rascunho.'
        }
        if ($data.html -cmatch '\[\p{Lu}[\p{Lu}\p{M}0-9_ -]*\]') {
            throw 'A mensagem contém marcadores sem substituição.'
        }
        if ($Mode -eq 'draft') {
            $checks = $data.expected
            if ($null -eq $checks -or $checks.greeting -isnot [string] -or [string]::IsNullOrWhiteSpace($checks.greeting) -or
                $null -eq $checks.links -or @($checks.links | Where-Object { $_ -isnot [string] -or -not $_ }).Count -gt 0) {
                throw 'Faltam os critérios de conferência do rascunho (saudação e links).'
            }
        }
    }
    $stage = 'conectar'
    $app = New-Object -ComObject Outlook.Application
    $session = $app.Session
    $accounts = $session.Accounts
    if ($Mode -eq 'probe') {
        $stage = 'selecionar conta'
        $selected = Select-Account $app $session $accounts $data
        @{ status = 'ready'; version = $app.Version; folder = $selected.folder; account = $selected.identity } | ConvertTo-Json -Compress
        return
    }

    $stage = 'reservar acesso aos rascunhos'
    $mutex = [Threading.Mutex]::new($false, 'Local\BinatekRascunhosOutlook')
    try {
        $hasLock = $mutex.WaitOne(15000)
    } catch [Threading.AbandonedMutexException] {
        $hasLock = $true
    }
    if (-not $hasLock) { throw 'Outra operação de rascunhos ainda está em andamento nesta sessão do Windows.' }

    $stage = 'selecionar conta'
    $expected = $data.account
    if (-not $expected.email -or $expected.profile -cne $session.CurrentProfileName) {
        throw 'O perfil do Outlook mudou desde a confirmação do lote.'
    }
    $account = Find-Account $accounts $expected.email
    if ($null -eq $account) { throw 'A conta confirmada não está mais disponível no perfil do Outlook.' }
    $context = Get-AccountContext $session $account
    $folder = $context.folder
    $identity = $context.identity
    if ($expected.storeId -cne $identity.storeId -or $expected.folderId -cne $identity.folderId) {
        throw 'A pasta da conta confirmada mudou desde a confirmação do lote.'
    }

    if ($Mode -eq 'draft') {
        $stage = 'buscar duplicados'
        $existing = Find-Draft $folder $data $identity
        if (-not $existing) {
            $legacyFolder = $session.GetDefaultFolder(16)
            if ($null -ne $legacyFolder -and ($legacyFolder.StoreID -cne $folder.StoreID -or $legacyFolder.EntryID -cne $folder.EntryID)) {
                $existing = Find-Draft $legacyFolder $data $identity
            }
        }
        if ($existing) {
            $entryId = $existing.entryId
            if ([string]::IsNullOrWhiteSpace($existing.subject)) {
                throw 'O rascunho existente está sem assunto. Confira o item antes de retomar.'
            }
            @{ status = 'existing'; entryId = $entryId; account = $identity } | ConvertTo-Json -Compress
            return
        }
        if ($data.reconcileOnly -eq $true) {
            @{ status = 'not-found'; account = $identity } | ConvertTo-Json -Compress
            return
        }
    }

    $stage = 'preencher mensagem'
    $items = $folder.Items
    $mail = $items.Add('IPM.Note')
    $mail.BodyFormat = 2 # olFormatHTML
    $mail.InternetCodepage = 65001
    $mail.To = $data.email
    $mail.HTMLBody = $data.html
    $properties = $mail.UserProperties
    $marker = $properties.Add('BinatekDraftKey', 1, $false)
    $marker.Value = $data.key
    $stage = 'selecionar conta'
    Set-MailAccount $mail $account $identity
    $stage = 'preencher assunto'
    $mail.Subject = $data.subject
    if ([string]::IsNullOrWhiteSpace($mail.Subject) -or $mail.Subject -cne $data.subject) {
        throw 'O Outlook não confirmou o assunto do modelo antes de salvar.'
    }
    if ($Mode -eq 'verify') {
        $stage = 'verificar mensagem'
        if ($mail.To -ne $data.email -or $mail.Subject -cne $data.subject -or
            -not $mail.HTMLBody.Contains($data.expectedGreeting) -or $marker.Value -cne $data.key -or $mail.EntryID) {
            throw 'Os campos lidos do Outlook diferem dos enviados ao COM.'
        }
        @{ status = 'verified'; account = $identity } | ConvertTo-Json -Compress
        return
    }

    $stage = 'salvar rascunho'
    $mail.Save()
    $entryId = $mail.EntryID
    $stage = 'confirmar rascunho'
    if (-not $entryId) { throw 'O Outlook não retornou o identificador do rascunho.' }
    Release-Com $marker
    $marker = $null
    Release-Com $properties
    $properties = $null
    Release-Com $mail
    $mail = $null
    $saved = $session.GetItemFromID($entryId, $identity.storeId)
    if ($null -eq $saved -or $saved.Sent -or (Get-DraftKey $saved) -cne $data.key) {
        throw 'O rascunho salvo não pôde ser confirmado pelo identificador.'
    }
    Assert-MailAccount $saved $identity
    Assert-DraftContent $saved $data
    @{ status = 'created'; entryId = $entryId; account = $identity } | ConvertTo-Json -Compress
} catch {
    $knownEntryId = if ($entryId) { [string]$entryId } else { $null }
    @{ status = 'error'; stage = $stage; message = $_.Exception.Message; entryId = $knownEntryId } | ConvertTo-Json -Compress
    exit 1
} finally {
    Release-Com $saved
    Release-Com $marker
    Release-Com $properties
    Release-Com $mail
    Release-Com $items
    Release-Com $legacyFolder
    Release-Com $folder
    Release-Com $account
    Release-Com $accounts
    Release-Com $session
    Release-Com $app
    if ($hasLock) { $mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
}
