# 記帳軟體正式站 Playwright 實測啟動器（見 README.md）。12/1 改個人版：只用一個測試帳號。
# Email 與密碼都在執行時輸入；密碼不會顯示，只放在這個 PowerShell 程序的環境變數，跑完立即清除。
# 要測本機版本（還沒上線的分支）：先設定 $env:FIN_E2E_BASE = 'http://localhost:<埠>/' 再執行。
$env:FIN_E2E_EMAIL = Read-Host '測試帳號 Email'
$sa = Read-Host -AsSecureString '密碼（不會顯示）'
$env:FIN_E2E_PASS = [System.Net.NetworkCredential]::new('', $sa).Password
try {
  node "$PSScriptRoot\finance-e2e.js" "$PSScriptRoot\out"
} finally {
  Remove-Item Env:FIN_E2E_PASS, Env:FIN_E2E_EMAIL -ErrorAction SilentlyContinue
}
