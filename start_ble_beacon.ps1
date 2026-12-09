param(
    [string]$ServiceUuid = "9f3a0001-7b4c-4d2e-9a10-5c8e00101001",
    [string]$CharacteristicUuid = "9f3a0002-7b4c-4d2e-9a10-5c8e00101001"
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderAdvertisingParameters, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicParameters, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattProtectionLevel, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRTOp($op, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    $task.Wait()
    return $task.Result
}

$svcGuid = [Guid]$ServiceUuid
$chrGuid = [Guid]$CharacteristicUuid
$op = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider]::CreateAsync($svcGuid)
$res = Await-WinRTOp $op ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderResult])

if ($res.Error -ne "Success") {
    throw "Could not start Windows BLE GATT Service ($($res.Error)). Make sure Bluetooth is turned ON in Windows Settings."
}

$provider = $res.ServiceProvider

$charParams = New-Object Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicParameters
$charParams.CharacteristicProperties = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties]::Read
$charParams.ReadProtectionLevel = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattProtectionLevel]::Plain
$charParams.UserDescription = "Smart Presence Classroom Beacon"
$bytes = [System.Text.Encoding]::UTF8.GetBytes("SmartPresence-BLE")
$charParams.StaticValue = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($bytes)

$charRes = Await-WinRTOp ($provider.Service.CreateCharacteristicAsync($chrGuid, $charParams)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicResult])
if ($charRes.Error -ne "Success") {
    throw "Could not create BLE GATT Characteristic ($($charRes.Error))."
}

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
Write-Host " Char UUID    : $CharacteristicUuid"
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
