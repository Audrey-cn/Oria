# New CC 可选的 Windows 开发环境检查。
# 用法: npm run env:init

function Initialize-Environment {
    Write-Host "检查开发环境..." -ForegroundColor Cyan

    $requiredCommands = @("node", "npm", "python")
    foreach ($command in $requiredCommands) {
        if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
            throw "未在 PATH 中找到 $command，请先安装并重新打开 PowerShell。"
        }
    }

    Write-Host "环境检查完成!" -ForegroundColor Green
    Write-Host ""
    Write-Host "当前 Python 版本: $(python --version 2>&1)" -ForegroundColor White
    Write-Host "当前 Node 版本: $(node --version 2>&1)" -ForegroundColor White
    Write-Host "当前 npm 版本: $(npm --version 2>&1)" -ForegroundColor White
}

Initialize-Environment
