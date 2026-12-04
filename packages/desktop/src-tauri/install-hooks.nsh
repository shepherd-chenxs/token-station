; Node 及完整许可证随安装包分发；新安装目录仍由 Tauri 的标准安装器检查。
; 不按名称强杀进程、不删除其它服务的锁、不覆盖已有配置。
!macro NSIS_HOOK_PREINSTALL
  ; 中文产品名是旧安装身份。标准检查只覆盖 $INSTDIR，会漏掉旧目录里仍在运行的程序。
  ReadRegStr $R8 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\词元驿站" "InstallLocation"
  ${If} $R8 == ""
    StrCpy $R8 "$LOCALAPPDATA\词元驿站"
  ${EndIf}
  StrCpy $R9 $R8 1
  ${If} $R9 == '"'
    StrCpy $R8 $R8 "" 1
    StrCpy $R8 $R8 -1
  ${EndIf}
  ${If} $R8 != $INSTDIR
    ; Restart Manager 等待旧桌面程序退出；其退出事件会停止自有服务并释放数据目录。
    !insertmacro CheckIfAppIsRunning "$R8\token-station-desktop.exe" "词元驿站"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$PROFILE\.token-station"
!macroend
