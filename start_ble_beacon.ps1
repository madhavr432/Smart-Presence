param(
    [string]$ServiceUuid = "9f3a0001-7b4c-4d2e-9a10-5c8e00101001"
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderAdvertisingParameters, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRTOp($op, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    $task.Wait()
    return $task.Result
}

$guid = [Guid]$ServiceUuid
$op = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider]::CreateAsync($guid)
$res = Await-WinRTOp $op ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderResult])

if ($res.Error -ne "Success") {
    throw "Could not start Windows BLE GATT Service ($($res.Error)). Make sure Bluetooth is turned ON in Windows Settings."
}

$provider = $res.ServiceProvider
$adv = New-Object Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderAdvertisingParameters
$adv.IsDiscoverable = $true
$adv.IsConnectable = $true

$provider.StartAdvertising($adv)
Start-Sleep -Milliseconds 600

Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " Smart Presence Laptop BLE Beacon is ACTIVE" -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " PC Name      : $env:COMPUTERNAME"
Write-Host " Service UUID : $ServiceUuid"
Write-Host " Status       : $($provider.AdvertisementStatus)"
if ($provider.AdvertisementStatus -ne "Started") {
    Write-Host " Warning      : Bluetooth may be turned OFF in Windows Settings." -ForegroundColor Yellow
}
Write-Host ""
Write-Host " Keep this window open while taking attendance."
Write-Host " Press Ctrl+C to stop broadcasting."
Write-Host "==================================================" -ForegroundColor Cyan

try {
    while ($true) {
        Start-Sleep -Seconds 1
    }
} finally {
    if ($provider) {
        try {
            $provider.StopAdvertising()
        } catch {
        }
    }
    Write-Host "BLE Beacon stopped." -ForegroundColor Yellow
}
