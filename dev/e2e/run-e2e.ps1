# 記帳軟體正式站 Playwright 實測啟動器（見 README.md）。
# Email 與密碼都在執行時輸入；密碼不會顯示，只放在這個 PowerShell 程序的環境變數，跑完立即清除。
$env:FIN_E2E_EMAIL_A = Read-Host '測試帳號 A（擁有者）Email'
$env:FIN_E2E_EMAIL_B = Read-Host '測試帳號 B（受邀者）Email'
$sa = Read-Host -AsSecureString 'A 的密碼（不會顯示）'
$sb = Read-Host -AsSecureString 'B 的密碼（直接按 Enter＝與 A 相同）'
$env:FIN_E2E_PASS_A = [System.Net.NetworkCredential]::new('', $sa).Password
$pb = [System.Net.NetworkCredential]::new('', $sb).Password
$env:FIN_E2E_PASS_B = $(if ($pb) { $pb } else { $env:FIN_E2E_PASS_A })
try {
  node "$PSScriptRoot\finance-e2e.js" "$PSScriptRoot\out"
} finally {
  Remove-Item Env:FIN_E2E_PASS_A, Env:FIN_E2E_PASS_B, Env:FIN_E2E_EMAIL_A, Env:FIN_E2E_EMAIL_B -ErrorAction SilentlyContinue
}
