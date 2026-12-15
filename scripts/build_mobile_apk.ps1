#Requires -Version 7.0
<#
Build a sideloadable preview APK on Windows. Production release signing stays in CI.
Provide JAVA_HOME, ANDROID_HOME and NDK_HOME or pass an isolated tool directory.
#>
param(
    [string] $ToolsRoot,
    [ValidateSet('aarch64','x86_64','armv7','i686')]
    [string[]] $Targets = @('aarch64','x86_64'),
    [switch] $SignOnly
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'Preview key storage uses Windows DPAPI.' }
$root = Split-Path -Parent $PSScriptRoot
$env:Path = "$HOME\.cargo\bin;$env:Path"
if ($ToolsRoot) {
    $ToolsRoot = (Resolve-Path $ToolsRoot).Path
    $env:ANDROID_HOME = Join-Path $ToolsRoot 'sdk'
    $env:JAVA_HOME = (Get-ChildItem "$ToolsRoot\jdk" -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
    $env:NDK_HOME = (Get-ChildItem "$env:ANDROID_HOME\ndk" -Directory | Sort-Object { [version] $_.Name } -Descending | Select-Object -First 1).FullName
    $env:GRADLE_USER_HOME = Join-Path $ToolsRoot 'gradle'
    $env:ANDROID_USER_HOME = Join-Path $ToolsRoot 'user'
}
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
$tools = (Get-ChildItem "$env:ANDROID_HOME\build-tools" -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
    Sort-Object { [version] $_.Name } -Descending | Select-Object -First 1).FullName
$android = "$root\mobile\src-tauri\gen\android"
$config = Get-Content "$root\mobile\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version

if (!$SignOnly) {
    Push-Location "$root\mobile"
    try {
        if (!(Test-Path 'node_modules\.bin\tauri.cmd')) { npm.cmd ci --no-audit --no-fund }
        if (!(Test-Path "$android\gradlew.bat")) {
            npm.cmd run tauri -- android init --ci --skip-targets-install
        }
        python "$PSScriptRoot\patch_android_project.py" $android
        # Kotlin incremental caches cannot relativize a C: Cargo registry to a D: project.
        $env:GRADLE_OPTS = "$env:GRADLE_OPTS -Dorg.gradle.project.kotlin.incremental=false -Dorg.gradle.workers.max=5"
        npm.cmd run tauri -- android build --ci --apk --target @Targets
    } finally { Pop-Location }
}

$release = "$android\app\build\outputs\apk\universal\release"
$raw = Get-ChildItem -Path $release -Filter '*-unsigned.apk' -File | Select-Object -First 1
if (!$raw) { throw "No unsigned release APK under $release" }
$metadata = Get-Content "$release\output-metadata.json" -Raw | ConvertFrom-Json
if ($metadata.elements[0].versionName -ne $version -or
    $metadata.elements[0].versionCode -ne $config.bundle.android.versionCode -or
    $metadata.applicationId -ne $config.identifier) {
    throw 'Unexpected Android package or version. Rebuild the APK before signing.'
}
$abis = @{aarch64='arm64-v8a'; x86_64='x86_64'; armv7='armeabi-v7a'; i686='x86'}
$expected = @($Targets | ForEach-Object { $abis[$_] })
$zip = [System.IO.Compression.ZipFile]::OpenRead($raw.FullName)
try {
    $actual = @($zip.Entries | ForEach-Object {
        if ($_.FullName -match '^lib/([^/]+)/libaperdex_mobile_lib\.so$') { $Matches[1] }
    })
    if (!$actual.Count -or (Compare-Object $expected $actual)) {
        throw "APK ABIs differ from requested targets: $actual"
    }
} finally { $zip.Dispose() }

$dest = Join-Path $root 'dist\android'
$keyDir = Join-Path $HOME '.android\aperdex-preview'
New-Item -ItemType Directory -Path $dest,$keyDir -Force | Out-Null
$key = Join-Path $keyDir 'preview.p12'
$protected = Join-Path $keyDir 'preview.dpapi'
$alias = 'aperdex-preview'
$aligned = Join-Path $release 'aperdex-aligned.apk'
$out = Join-Path $dest "Aperdex-$version-android-preview.apk"
if (!(Test-Path $key) -and !(Test-Path $protected)) {
    $password = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    ConvertTo-SecureString $password -AsPlainText -Force | ConvertFrom-SecureString |
        Set-Content -LiteralPath $protected -Encoding ascii -NoNewline
}
try {
    $secret = Get-Content -LiteralPath $protected -Raw | ConvertTo-SecureString
    $env:APERDEX_PREVIEW_PASSWORD = [Net.NetworkCredential]::new('', $secret).Password
    if (!(Test-Path $key)) {
        keytool.exe -genkeypair -keystore $key -storetype PKCS12 -storepass:env APERDEX_PREVIEW_PASSWORD -alias $alias -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Aperdex Mobile Preview,O=Aperdex'
    }
    & "$tools\zipalign.exe" -f -P 16 4 $raw.FullName $aligned
    & "$tools\apksigner.bat" sign --ks $key --ks-key-alias $alias --ks-pass env:APERDEX_PREVIEW_PASSWORD --v4-signing-enabled false --out $out $aligned
} finally {
    Remove-Item Env:APERDEX_PREVIEW_PASSWORD -ErrorAction SilentlyContinue
}
& "$tools\apksigner.bat" verify --verbose --print-certs $out
& "$tools\zipalign.exe" -c -P 16 4 $out
$hash = (Get-FileHash $out -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path $out -Leaf)" | Set-Content -LiteralPath "$out.sha256" -Encoding ascii
Get-Item -LiteralPath $out | Format-List FullName, Length
