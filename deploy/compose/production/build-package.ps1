[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]*$')][string]$Version
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$Dist = Join-Path $Root 'deploy\package\dist'
$Name = "asp-compose-$Version"
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("asp-compose-" + [guid]::NewGuid().ToString('N'))
$Stage = Join-Path $Work $Name
$Archive = Join-Path $Dist "$Name.tar.gz"
if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) { throw 'tar.exe introuvable' }
if (Test-Path -LiteralPath $Archive) { throw "Archive existante : $Archive" }

try {
    New-Item -ItemType Directory -Path $Stage -Force | Out-Null
    foreach ($file in 'compose.yml', 'pg_hba.conf', 'install.sh', 'build-images.sh', 'README.md') {
        $text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $file)).Replace("`r`n", "`n")
        if ($file -eq 'README.md') {
            $text = $text.Replace('asp-compose-1.0.1', $Name).Replace('TAG=1.0.1', "TAG=$Version")
        }
        [IO.File]::WriteAllText((Join-Path $Stage $file), $text, (New-Object Text.UTF8Encoding($false)))
    }
    Copy-Item -LiteralPath (Join-Path $Root 'deploy\compose\nginx.conf') -Destination $Stage
    New-Item -ItemType Directory -Path (Join-Path $Stage 'db') | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $Root 'db') -Filter '*.sql' -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $Stage 'db')
    }
    $migration = Join-Path $Stage 'db\migrate.sh'
    $text = [IO.File]::ReadAllText((Join-Path $Root 'db\migrate.sh')).Replace("`r`n", "`n")
    [IO.File]::WriteAllText($migration, $text, (New-Object Text.UTF8Encoding($false)))

    $paths = @(
        'src', 'public', 'api/src', 'api/scripts',
        'Dockerfile', '.dockerignore', 'index.html', 'package.json', 'package-lock.json',
        'postcss.config.ts', 'tailwind.config.ts', 'tsconfig.json', 'tsconfig.app.json',
        'tsconfig.node.json', 'vite.config.ts', 'vite-env.d.ts',
        'api/Dockerfile', 'api/.dockerignore', 'api/package.json', 'api/package-lock.json',
        'deploy/nginx.conf', 'deploy/package/postgres.Dockerfile', 'deploy/compose/Dockerfile.gateway'
    )
    $untracked = @(& git -C $Root ls-files --others --exclude-standard -- $paths)
    if ($LASTEXITCODE -ne 0) { throw 'Impossible de verifier les sources non suivies' }
    $untracked = @($untracked | Where-Object { $_ -notmatch '(^|/)(__tests__/|[^/]+\.test\.[^/]+$)' })
    if ($untracked.Count -gt 0) {
        throw "Sources non suivies : ajouter au suivi avant de creer le package : $($untracked -join ', ')"
    }
    $files = @(& git -C $Root ls-files -- $paths)
    if ($LASTEXITCODE -ne 0 -or $files.Count -eq 0) { throw 'Impossible de lister les sources suivies' }
    $source = Join-Path $Stage 'source'
    foreach ($file in $files) {
        if ($file -match '(^|/)(__tests__/|[^/]+\.test\.[^/]+$)') { continue }
        $relative = $file.Replace('/', '\')
        $destination = Join-Path $source $relative
        $parent = Split-Path -Parent $destination
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $Root $relative) -Destination $destination
    }
    $sums = Get-ChildItem -LiteralPath $Stage -Recurse -File | Sort-Object FullName | ForEach-Object {
        $relative = $_.FullName.Substring($Stage.Length).TrimStart('\', '/').Replace('\', '/')
        "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $relative"
    }
    [IO.File]::WriteAllText((Join-Path $Stage 'SHA256SUMS'), (($sums -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
    $config = @(
        'NEXUS_REGISTRY='
        "NEXUS_IMAGE_TAG=$Version"
        'PORTAL_URL='
        'AWX_BASE_URL='
        'AWX_ALLOWED_ORIGINS='
        'AWX_CLIENT_ID='
    )
    [IO.File]::WriteAllText((Join-Path $Stage 'config.env'), (($config -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
    New-Item -ItemType Directory -Path $Dist -Force | Out-Null
    & tar.exe -czf $Archive -C $Work $Name
    if ($LASTEXITCODE -ne 0) { throw "Creation de l'archive echouee" }
    Write-Host "Archive non signee : $Archive"
    Write-Warning 'Signer et verifier cette archive avant tout deploiement en production.'
}
finally {
    if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force }
}
