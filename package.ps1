$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
node test-release.mjs
if ($LASTEXITCODE) { throw 'Release metadata mismatch' }
$version=(Get-Content -Raw package.json | ConvertFrom-Json).version
$archive="release/ToyCreator-$version-windows-x64.zip"
$installer="release/ToyCreator-$version-windows-x64-setup.exe"
node test-user.mjs
if ($LASTEXITCODE) { throw 'User feature tests failed' }
node test-symmetry.mjs
if ($LASTEXITCODE) { throw 'Symmetric assembly test failed' }
node test-motion.mjs
if ($LASTEXITCODE) { throw 'Motion tests failed' }
node test-creator.mjs
if ($LASTEXITCODE) { throw 'Assembly tests failed' }
if (!$env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR=Join-Path $PSScriptRoot 'src-tauri/target' }
npm.cmd run desktop
if ($LASTEXITCODE) { throw 'Desktop build failed' }
New-Item -ItemType Directory -Force package,release | Out-Null
Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR/release/ToyCreator.exe" -Destination package/ToyCreator.exe
Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR/release/bundle/nsis/ToyCreator_${version}_x64-setup.exe" -Destination $installer
node verify.mjs
if ($LASTEXITCODE) { throw 'Package audit failed' }
$portable=Join-Path $PSScriptRoot "release/portable"
New-Item -ItemType Directory -Force "$portable/public" | Out-Null
Copy-Item -LiteralPath package/ToyCreator.exe,LICENSE,LICENSE-MODELS.txt,THIRD_PARTY.md -Destination $portable
Copy-Item -LiteralPath public/licenses,public/ldraw -Destination "$portable/public" -Recurse -Force
Compress-Archive -Path "$portable/*" -DestinationPath $archive -Force
$checksums=Get-FileHash -LiteralPath $installer,$archive -Algorithm SHA256 | ForEach-Object {
  '{0}  {1}' -f $_.Hash.ToLowerInvariant(),(Split-Path $_.Path -Leaf)
}
$checksums | Set-Content -Encoding ascii -Path release/SHA256SUMS.txt
$checksums
