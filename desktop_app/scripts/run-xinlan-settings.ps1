param(
  [Parameter(Mandatory=$true)][string]$Python,
  [Parameter(Mandatory=$true)][string]$Script,
  [Parameter(Mandatory=$true)][string]$Client,
  [Parameter(Mandatory=$true)][string]$Result,
  [string]$Group,
  [string]$VerifyGroupRequest,
  [string]$CredentialTarget,
  [ValidateSet('','1')][string]$EnableMsHelper
)
$ErrorActionPreference='Stop'
foreach($value in @($Python,$Script,$Client,$Result,$Group,$VerifyGroupRequest,$CredentialTarget)) {
  if($value.Contains('"') -or $value.Contains("`n") -or $value.Contains("`r")) { throw 'Invalid path argument' }
}
$arguments=@(('"{0}"' -f $Script),'--client',('"{0}"' -f $Client),'--result',('"{0}"' -f $Result))
if($Group) { $arguments+=@('--group',('"{0}"' -f $Group)) }
if($VerifyGroupRequest) { $arguments+=@('--verify-group-request',('"{0}"' -f $VerifyGroupRequest)) }
if($CredentialTarget) { $arguments+=@('--credential-target',('"{0}"' -f $CredentialTarget)) }
if($EnableMsHelper -eq '1') { $arguments+=@('--enable-ms-helper') }
$child=Start-Process -FilePath $Python -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
if($child.ExitCode -eq 5) {
  # Only request elevation when Windows denied access to the client process.
  $child=Start-Process -FilePath $Python -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru
}
if(Test-Path -LiteralPath $Result) { Get-Content -LiteralPath $Result -Raw -Encoding utf8 | Write-Output }
exit $child.ExitCode
