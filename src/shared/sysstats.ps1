# Machine-wide usage for the Resources view. One JSON line now, then one for every line read from stdin.
# Perf classes are used instead of Get-Counter because their names are not localised.
$ErrorActionPreference = 'SilentlyContinue'
$adapters = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*'
$vramTotal = (Get-ItemProperty $adapters | ForEach-Object { $_.'HardwareInformation.qwMemorySize' } | Measure-Object -Maximum).Maximum
while ($true) {
  $cpu = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'"
  $os = Get-CimInstance Win32_OperatingSystem -Property TotalVisibleMemorySize, FreePhysicalMemory
  $drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -Property DeviceID, Size, FreeSpace |
    ForEach-Object { @{ name = $_.DeviceID; total = $_.Size; free = $_.FreeSpace } })
  $io = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
  $net = @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface)
  # Like Task Manager: add up each GPU engine over all processes and report the busiest one.
  $engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)
  $gpu = $null
  if ($engines.Count) {
    $busiest = $engines | Group-Object { $_.Name -replace '^pid_\d+_', '' } |
      ForEach-Object { ($_.Group | Measure-Object UtilizationPercentage -Sum).Sum } | Measure-Object -Maximum
    $gpu = [math]::Min(100, $busiest.Maximum)
  }
  $vram = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Measure-Object DedicatedUsage -Maximum).Maximum
  $out = @{
    cpu = $(if ($cpu) { [double]$cpu.PercentProcessorTime })
    memTotal = [double]$os.TotalVisibleMemorySize * 1024
    memUsed = ([double]$os.TotalVisibleMemorySize - [double]$os.FreePhysicalMemory) * 1024
    drives = $drives
    diskRead = $(if ($io) { [double]$io.DiskReadBytesPersec })
    diskWrite = $(if ($io) { [double]$io.DiskWriteBytesPersec })
    netDown = $(if ($net.Count) { [double]($net | Measure-Object BytesReceivedPersec -Sum).Sum })
    netUp = $(if ($net.Count) { [double]($net | Measure-Object BytesSentPersec -Sum).Sum })
    gpu = $gpu
    vramUsed = $vram
    vramTotal = $vramTotal
  }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 4))
  if ([Console]::In.ReadLine() -eq $null) { break }
}
