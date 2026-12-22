$ErrorActionPreference = 'Stop'
$src = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$utf8 = New-Object Text.UTF8Encoding($false)

function New-Map {
    return ,([Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal))
}

function Convert-JsonElement($Element) {
    switch ($Element.ValueKind.ToString()) {
        'Object' {
            $map = New-Map
            foreach ($property in $Element.EnumerateObject()) {
                $map[$property.Name] = Convert-JsonElement $property.Value
            }
            return ,$map
        }
        'Array' {
            $items = [Collections.Generic.List[object]]::new()
            foreach ($item in $Element.EnumerateArray()) { $items.Add((Convert-JsonElement $item)) }
            return ,$items.ToArray()
        }
        'String' { return $Element.GetString() }
        'Number' { return $Element.GetDouble() }
        'True' { return $true }
        'False' { return $false }
        'Null' { return $null }
    }
}

function Read-Json([string]$Text) {
    try {
        if ($PSVersionTable.PSVersion.Major -ge 7) {
            # ConvertFrom-Json can turn date-looking titles and identifiers into DateTime values.
            $document = [Text.Json.JsonDocument]::Parse($Text)
            try { return ,(Convert-JsonElement $document.RootElement) }
            finally { $document.Dispose() }
        }
        return ,$script:serializer.DeserializeObject($Text)
    } catch {
        $cause = $_.Exception.GetBaseException()
        if ($cause -is [ArgumentException] -or $cause.GetType().FullName -like 'System.Text.Json.*Exception') {
            throw [FormatException]::new('Invalid JSON.', $cause)
        }
        throw
    }
}

function As-Object($Value) {
    if ($Value -is [Collections.IDictionary]) { return ,$Value }
    return ,(New-Map)
}

function Map-Get($Map, $Key) {
    if ($null -ne $Key) { return $Map[[string]$Key] }
}

function First-Value([object[]]$Values) {
    foreach ($value in $Values) { if ($value) { return $value } }
}

function Get-Digest([string]$Value, [int]$Length) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($hash.ComputeHash($utf8.GetBytes($Value)))).Replace('-', '').ToLowerInvariant().Substring(0, $Length)
    } finally { $hash.Dispose() }
}

function Test-Count($Value) {
    return (($Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [decimal]) -and
        $Value -ge 0 -and $Value -le 9007199254740991 -and $Value % 1 -eq 0)
}

function Get-Identifier($Value) {
    if ($Value -is [string] -and $Value -cmatch '^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,95}$') { return $Value }
}

function Get-ModelName($Value) {
    if ($Value -is [string] -and $Value -cmatch '^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,95}$') { return $Value }
    return 'Unreported'
}

function Open-SharedReader([string]$File, [bool]$DetectEncodingFromByteOrderMarks = $false) {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.FileStream]::new($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try { return [IO.StreamReader]::new($stream, $utf8, $DetectEncodingFromByteOrderMarks) }
    catch { $stream.Dispose(); throw }
}

function Test-Missing($ErrorRecord) {
    $cause = $ErrorRecord.Exception.GetBaseException()
    return ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException])
}

function Test-Unreadable($ErrorRecord) {
    $cause = $ErrorRecord.Exception.GetBaseException()
    return ($cause -is [UnauthorizedAccessException] -or $cause -is [Security.SecurityException] -or
        ($cause -is [IO.IOException] -and ($cause.HResult -band 0xffff) -in @(5, 13, 16, 32, 33)))
}

function Read-WorkspaceFields([string]$File, $Stats) {
    $fields = New-Map
    try {
        $attributes = [IO.File]::GetAttributes($File)
        if (($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
            ([IO.FileInfo]::new($File)).Length -gt 262144) {
            $Stats['metadataSkipped']++
            return ,$fields
        }
        $reader = Open-SharedReader $File $true
        try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
        if ($text.StartsWith([string][char]0xfeff, [StringComparison]::Ordinal)) { $text = $text.Substring(1) }
        $lines = $text -split '\r?\n'
    } catch {
        if (Test-Missing $_) { return ,$fields }
        if (-not (Test-Unreadable $_)) { throw }
        $Stats['metadataSkipped']++
        return ,$fields
    }
    for ($i = 0; $i -lt $lines.Length; $i++) {
        $match = [regex]::Match($lines[$i], '^(name|title|summary|repository|git_root|cwd):\s*(.*?)\s*$')
        if (-not $match.Success) { continue }
        $value = $match.Groups[2].Value
        if ($value -cmatch '^[>|][+-]?$') {
            $parts = [Collections.Generic.List[string]]::new()
            while ($i + 1 -lt $lines.Length -and $lines[$i + 1] -match '^(?:\s|$)') {
                $i++
                $parts.Add($lines[$i].Trim())
            }
            $value = $parts -join ' '
        } elseif ($value.StartsWith('"')) {
            try { $value = Read-Json $value }
            catch [FormatException] { $Stats['metadataSkipped']++; continue }
        } elseif ($value.StartsWith("'") -and $value.EndsWith("'")) {
            $value = if ($value.Length -ge 2) { $value.Substring(1, $value.Length - 2).Replace("''", "'") } else { '' }
        } elseif ($value -match '^(?:~|null)$') {
            continue
        } else {
            $value = [regex]::Replace($value, '\s+#.*$', '')
        }
        if ($value -is [string] -and $value.Trim()) { $fields[$match.Groups[1].Value] = $value.Trim() }
    }
    return ,$fields
}

function Clean-Label($Value) {
    if ($Value -isnot [string]) { return '' }
    $label = [regex]::Replace([regex]::Replace($Value, '[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', ' '), '\s+', ' ').Trim()
    return $label.Substring(0, [Math]::Min(160, $label.Length))
}

function Normalize-ProjectPath([string]$Value, [bool]$Windows) {
    $separator = if ($Windows) { '\' } else { '/' }
    if ($Windows) { $Value = $Value.Replace('/', '\') }
    $prefix = ''
    $tail = $Value
    if ($Windows -and $Value -match '^\\\\([^\\]+)\\+([^\\]+)') {
        $prefix = '\\' + $Matches[1] + '\' + $Matches[2] + '\'
        $tail = $Value.Substring($Matches[0].Length)
    } elseif ($Windows -and $Value -match '^[A-Za-z]:\\') {
        $prefix = $Value.Substring(0, 3)
        $tail = $Value.Substring(3)
    } elseif ($Value.StartsWith($separator)) {
        $prefix = $separator
    }
    $parts = [Collections.Generic.List[string]]::new()
    foreach ($part in $tail.Split([char]$separator)) {
        if (-not $part -or $part -ceq '.') { continue }
        if ($part -ceq '..') {
            if ($parts.Count -gt 0 -and $parts[$parts.Count - 1] -cne '..') { $parts.RemoveAt($parts.Count - 1) }
            elseif (-not $prefix) { $parts.Add($part) }
        } else { $parts.Add($part) }
    }
    $normalized = ($prefix + ($parts -join $separator)).TrimEnd([char[]]'\/')
    if (-not $normalized -and -not $prefix) { return '.' }
    return $normalized
}

function Get-ChatDescription($Meta, $Context, [string]$First) {
    $title = First-Value @((Clean-Label $Meta['name']), (Clean-Label $Context['name']),
        (Clean-Label $Meta['title']), (Clean-Label $Meta['summary']))
    if (-not $title) { $title = 'Chat on ' + $First.Substring(0, 10) + ' at ' + $First.Substring(11, 5) + ' UTC' }
    foreach ($slug in @($Meta['repository'], $Context['repository'])) {
        if ($slug -is [string] -and $slug -cmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
            return @{ title = $title; project = $slug; projectKey = 'repo:' + $slug.ToLowerInvariant() }
        }
    }
    foreach ($directory in @($Meta['git_root'], $Context['gitRoot'], $Meta['cwd'], $Context['cwd'])) {
        if ($directory -isnot [string] -or -not $directory.Trim()) { continue }
        $windows = $directory -match '^[a-z]:[\\/]|^\\\\'
        $normalized = Normalize-ProjectPath $directory $windows
        $separator = if ($windows) { '\' } else { '/' }
        $label = Clean-Label (($normalized -split [regex]::Escape($separator))[-1])
        if (-not $label -or $label -match '^[A-Za-z]:$' -or $label -ceq '.') { continue }
        $identity = if ($windows) { $normalized.ToLowerInvariant() } else { $normalized }
        return @{ title = $title; project = $label; projectKey = 'folder:' + (Get-Digest $identity 16) }
    }
    return @{ title = $title; project = 'Unassigned project'; projectKey = 'unknown' }
}

function Read-Session([string]$File, [string]$Session, $Stats, $Context) {
    $rows = [Collections.Generic.List[object]]::new()
    $starts = New-Map; $agents = New-Map; $parents = New-Map; $messages = New-Map; $skillTurns = New-Map
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $reader = Open-SharedReader $File
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if (-not $line.Trim()) { continue }
            try { $event = Read-Json $line }
            catch [FormatException] { $Stats['invalid']++; continue }
            if ($event -isnot [Collections.IDictionary] -or $event['data'] -isnot [Collections.IDictionary]) { continue }
            $data = $event['data']; $kind = $event['type']
            if ($kind -ceq 'session.start' -and $data['context'] -is [Collections.IDictionary]) {
                foreach ($key in @('repository', 'gitRoot', 'cwd')) {
                    if ($data['context'][$key] -is [string]) { $Context[$key] = $data['context'][$key] }
                }
            }
            if ($kind -ceq 'session.title_changed' -and $data['title'] -is [string]) { $Context['name'] = $data['title'] }
            $agentId = First-Value @($event['agentId'], $data['agentId'])
            if ($kind -ceq 'assistant.message') {
                if ($data['apiCallId']) { $messages[$data['apiCallId']] = @{ agentId = $agentId; parent = $data['parentToolCallId']; turn = $data['interactionId'] } }
                continue
            }
            if ($kind -ceq 'tool.execution_start') {
                if ($data['toolCallId']) { $starts[$data['toolCallId']] = @{ tool = (Get-Identifier $data['toolName']); agentId = $agentId; parent = $data['parentToolCallId'] } }
                continue
            }
            $request = $kind -ceq 'session.usage_record'
            $skill = $kind -ceq 'skill.invoked'; $agent = $kind -ceq 'subagent.started'
            if (-not ($request -or $skill -or $agent -or $kind -ceq 'tool.execution_complete')) { continue }
            $time = [DateTimeOffset]::MinValue
            if ($event['timestamp'] -isnot [string] -or
                -not [DateTimeOffset]::TryParse($event['timestamp'], [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::AllowWhiteSpaces, [ref]$time) -or
                ($request -and $data['usage'] -isnot [Collections.IDictionary])) {
                $Stats['invalid']++
                continue
            }
            $usage = As-Object $data['usage']
            $identity = if ($request) { First-Value @($usage['apiCallId'], $event['id']) }
                elseif ($skill) { $event['id'] } else { First-Value @($data['toolCallId'], $event['id']) }
            if ($identity -and -not $seen.Add($kind + ':' + $identity)) { continue }
            $start = As-Object (Map-Get $starts $data['toolCallId'])
            $tool = First-Value @($start['tool'], (Get-Identifier $data['toolName']))
            $name = First-Value @((Get-Identifier $data['agentName']), (Get-Identifier $data['agentType']))
            if ($agent) {
                if ($agentId -and $name) { $agents[$agentId] = $name }
                if ($data['toolCallId'] -and ($agentId -or $name)) { $parents[$data['toolCallId']] = @{ agentId = $agentId; name = $name } }
            }
            $feature = if ($request) { 'requests' } elseif ($skill) { 'skills' } elseif ($agent) { 'agents' }
                else { First-Value @((Map-Get $script:groups ($tool -creplace '^functions\.', '')), 'other') }
            $record = @{
                session = $Session; source = 'cli'; startedAt = $time.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
                feature = $feature
                kind = $(if ($request) { 'request' } elseif ($skill) { 'skill' } elseif ($agent) { 'agent' } else { 'tool' })
                model = $(if ($request) { Get-ModelName $usage['model'] } else { Get-ModelName $data['model'] })
                tool = $(if (-not ($request -or $skill -or $agent)) { $tool } else { $null })
                tokens = $(if ($request -and (Test-Count $usage['inputTokens']) -and (Test-Count $usage['outputTokens'])) { $usage['inputTokens'] + $usage['outputTokens'] } else { $null })
                success = $(if (-not ($request -or $skill -or $agent) -and $data['success'] -is [bool]) { $data['success'] } else { $null })
            }
            if ($request) {
                foreach ($field in $script:config['tokenFields']) {
                    $record[$field] = if (Test-Count $usage[$field]) { $usage[$field] } else { $null }
                }
                $billing = As-Object $usage['copilotUsage']
                $amount = $billing['totalNanoAiu']; $status = $usage['aiCreditsStatus']
                $validStatus = -not $usage.ContainsKey('aiCreditsStatus') -or $status -cin @('complete', 'partial', 'unavailable')
                $available = $validStatus -and $status -cne 'unavailable' -and (Test-Count $amount)
                $record['totalNanoAiu'] = if ($available) { $amount } else { $null }
                $record['aiCreditsStatus'] = if ($available) { First-Value @($status, 'complete') } else { 'unavailable' }
                if (-not $validStatus -or ($null -ne $amount -and -not (Test-Count $amount)) -or
                    ($status -cin @('complete', 'partial') -and -not (Test-Count $amount))) { $Stats['invalidCredits']++ }
                $directSkill = Get-Identifier (First-Value @($usage['skillName'], $data['skillName']))
                if ($directSkill) { $record['skill'] = $directSkill }
            }
            if ($skill) { $record['skill'] = First-Value @((Get-Identifier $data['name']), 'Unnamed skill') }
            $rows.Add(@{
                record = $record; agentId = (First-Value @($agentId, $(if (-not $agent) { $start['agentId'] })))
                name = $(if ($agent) { $name } else { $null })
                parent = (First-Value @($data['parentToolCallId'], $(if ($request) { $usage['parentToolCallId'] }), $(if (-not $agent) { $start['parent'] })))
                turn = (First-Value @($data['interactionId'], $(if ($request) { $usage['interactionId'] })))
                call = $(if ($request) { $usage['apiCallId'] } else { $null })
            })
        }
    } finally { $reader.Dispose() }
    foreach ($item in $rows) {
        $message = As-Object (Map-Get $messages $item['call'])
        $parent = As-Object (Map-Get $parents (First-Value @($item['parent'], $message['parent'])))
        $identity = First-Value @($item['agentId'], $message['agentId'], $parent['agentId'])
        $fallback = if ($identity) { 'Agent ' + (Get-Digest ([string]$identity) 6) } else { 'Main / untagged' }
        $item['record']['agent'] = First-Value @($item['name'], (Map-Get $agents $identity), $parent['name'], $fallback)
        $turn = First-Value @($item['turn'], $message['turn'])
        $item['turnKey'] = if ($turn) {
            ConvertTo-Json -InputObject @((First-Value @($identity, $item['parent'], $message['parent'], '')), $turn) -Compress
        } else { $null }
        if ($item['record']['kind'] -ceq 'skill' -and $item['turnKey']) {
            if (-not $skillTurns.ContainsKey($item['turnKey'])) { $skillTurns[$item['turnKey']] = [Collections.Generic.List[string]]::new() }
            if (-not $skillTurns[$item['turnKey']].Contains($item['record']['skill'])) { $skillTurns[$item['turnKey']].Add($item['record']['skill']) }
        }
    }
    $result = [Collections.Generic.List[object]]::new()
    foreach ($item in $rows) {
        if ($item['record']['kind'] -ceq 'request' -and $item['turnKey'] -and $skillTurns.ContainsKey($item['turnKey'])) {
            $item['record']['turnSkills'] = $skillTurns[$item['turnKey']].ToArray()
        }
        $result.Add($item['record'])
    }
    return ,$result.ToArray()
}

function Get-Snapshot([string]$Root) {
    $stats = @{ logs = 0; unreadable = 0; invalid = 0; invalidCredits = 0; metadataSkipped = 0 }
    $rows = [Collections.Generic.List[object]]::new()
    $chats = New-Map
    $directories = @()
    try { $directories = [IO.Directory]::GetDirectories($Root) }
    catch {
        if (Test-Unreadable $_) { $stats['unreadable']++ }
        elseif (-not (Test-Missing $_)) { throw }
    }
    [Array]::Sort($directories, [StringComparer]::Ordinal)
    foreach ($directory in $directories) {
        try {
            if ([IO.File]::GetAttributes($directory) -band [IO.FileAttributes]::ReparsePoint) { continue }
            $file = Join-Path $directory 'events.jsonl'
            if ([IO.File]::GetAttributes($file) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { continue }
            $session = Get-Digest ([IO.Path]::GetFileName($directory)) 12
            $context = New-Map
            $sessionRows = Read-Session $file $session $stats $context
            if ($sessionRows.Count -gt 0) {
                $meta = Read-WorkspaceFields (Join-Path $directory 'workspace.yaml') $stats
                $first = ($sessionRows | ForEach-Object { $_['startedAt'] } | Sort-Object -CaseSensitive | Select-Object -First 1)
                $chats[$session] = Get-ChatDescription $meta $context $first
                $rows.AddRange([object[]]$sessionRows)
            }
            $stats['logs']++
        } catch {
            if (Test-Missing $_) { continue }
            if (-not (Test-Unreadable $_)) { throw }
            $stats['unreadable']++
        }
    }
    if ($rows.Count -eq 0) {
        throw "No supported usage events found ($($stats['logs']) CLI logs, $($stats['invalid']) invalid records, $($stats['unreadable']) unreadable). Run a Copilot CLI chat under this profile and refresh."
    }
    return @{ generatedAt = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture); rows = $rows.ToArray(); chats = $chats; stats = $stats }
}

try {
    if (@($args | Where-Object { $_ -cne '--no-open' }).Count -gt 0) {
        throw 'Usage: powershell -NoProfile -File src\powershell\collect.ps1 [--no-open]. Only Copilot CLI history is collected.'
    }
    if ($PSVersionTable.PSVersion.Major -lt 7) {
        Add-Type -AssemblyName System.Web.Extensions
        $script:serializer = [Web.Script.Serialization.JavaScriptSerializer]::new()
        $script:serializer.MaxJsonLength = [int]::MaxValue
    }
    $script:config = Read-Json ([IO.File]::ReadAllText((Join-Path $src 'collector-config.json'), $utf8))
    $script:groups = New-Map
    foreach ($group in $script:config['tools'].Keys) {
        foreach ($tool in $script:config['tools'][$group]) { $script:groups[$tool] = $group }
    }
    $homeDirectory = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME '.copilot' }
    $snapshot = Get-Snapshot (Join-Path $homeDirectory 'session-state')
    $template = [IO.File]::ReadAllText((Join-Path $src 'index.html'), $utf8)
    $marker = $script:config['templateMarker']
    if (-not $template.Contains($marker)) { throw 'Missing dashboard template marker.' }
    $json = (ConvertTo-Json -InputObject $snapshot -Depth 100 -Compress).Replace('<', '\u003c')
    $position = $template.IndexOf($marker, [StringComparison]::Ordinal)
    $html = $template.Substring(0, $position) + '<script id="snapshot" type="application/json">' + $json + '</script>' + $template.Substring($position + $marker.Length)
    $temporary = Join-Path $src ('my-usage.' + [Guid]::NewGuid().ToString() + '.tmp')
    $output = Join-Path $src 'my-usage.html'
    try {
        $stream = [IO.FileStream]::new($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try {
            if ($env:OS -ne 'Windows_NT') {
                [IO.File]::SetUnixFileMode($temporary, [IO.UnixFileMode]'UserRead, UserWrite')
            }
            $writer = [IO.StreamWriter]::new($stream, $utf8)
            try { $writer.Write($html) } finally { $writer.Dispose() }
        } finally { $stream.Dispose() }
        if ([IO.File]::Exists($output)) { [IO.File]::Replace($temporary, $output, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $output) }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
    [Console]::WriteLine("Updated src/my-usage.html: $($snapshot['rows'].Count) events from $($snapshot['stats']['logs']) Copilot CLI logs.")
    if ($snapshot['stats']['invalid'] -or $snapshot['stats']['unreadable']) {
        [Console]::Error.WriteLine("Partial coverage: skipped $($snapshot['stats']['invalid']) invalid records and $($snapshot['stats']['unreadable']) unreadable logs.")
    }
    exit 0
} catch {
    [Console]::Error.WriteLine("Cannot generate report: $($_.Exception.Message)")
    [Console]::Error.WriteLine('No report was refreshed.')
    exit 1
}
