<# 
.SYNOPSIS
    Run the Undetectable AI Overlay with NVIDIA API key from .env

.DESCRIPTION
    Loads .env file, sets NVIDIA_API_KEY, and starts the Electron app.
    Create a .env file with your NVIDIA_API_KEY first (copy from .env.example).
#>

param(
    [switch]$Install = $false
)

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$envFile = Join-Path $projectDir '.env'

if ($Install) {
    Write-Host "Installing dependencies..." -ForegroundColor Cyan
    cd $projectDir
    npm install
    exit
}

if (-not (Test-Path $envFile)) {
    Write-Warning "No .env file found. Copy .env.example to .env and add your NVIDIA_API_KEY"
    Write-Host "Get free API key at: https://build.nvidia.com/explore/discover" -ForegroundColor Yellow
    Read-Host "Press Enter to continue anyway (will show API key warning in app)"
} else {
    # Load .env
    Get-Content $envFile | ForEach-Object {
        if ($_ -match '^([^#=]+)=(.*)$') {
            $name = $matches[1].Trim()
            $value = $matches[2].Trim().Trim('"', "'")
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            Write-Host "Loaded: $name" -ForegroundColor Green
        }
    }
}

cd $projectDir
Write-Host "Starting Undetectable Overlay..." -ForegroundColor Cyan
Write-Host "Toggle with: Ctrl+Shift+Space" -ForegroundColor Gray
npm run dev