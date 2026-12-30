# Only called by a user-initiated hotkey. No clipboard fallback.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$focus = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($null -eq $focus -or $focus.Current.IsPassword) { exit 0 }
$pattern = $null
if ($focus.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
    $ranges = $pattern.GetSelection()
    if ($ranges.Length -eq 1) {
        $value = $ranges[0].GetText(50001)
        if ($value.Length -le 50000) { [Console]::Write($value) }
    }
}

