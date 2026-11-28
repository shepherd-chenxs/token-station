Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
; 安装目录名保持英文，避免中文路径给命令行/工具带来麻烦（显示名仍用 PRODUCTNAME）
!define INSTALLDIRNAME "TokenStation"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; ================= 安装器界面（仿 TIM 安装器） =================

Var AppStartMenuFolder

!define HERO_H_U 116
!define HERO_W_U 331

; 颜色常量：SetCtlColors 使用 0xRRGGBB，DWM 标题栏使用 0x00BBGGRR
!define CLR_BLUE       0x3B7CF6
!define CLR_CAPTION    0x00F67C3B
!define CLR_WHITE      0xFFFFFF
!define CLR_DARK       0x1F2329
!define CLR_GRAY       0x8A9099
!define CLR_FIELD_BORDER 0xD9D9D9
!define CLR_BTN_OFF    0xE9E5E1
!define CLR_BTN_OFFTXT 0xB3B8BD
!define CLR_BTN_FILL   0xF7F9FC
; GDI 画刷用 COLORREF（0x00BBGGRR），与 SetCtlColors 的 0xRRGGBB 相反，单独定义
!define CLR_BLUE_GDI     0x00F67C3B
!define CLR_BTN_OFF_GDI  0x00E1E5E9
; 折叠箭头字形：Segoe MDL2 Assets 图标字体（源码中为不可见的 PUA 字符）
!define CHEVRON_DOWN "" ; U+E70D ChevronDown
!define CHEVRON_UP ""   ; U+E70E ChevronUp

!define MUI_CUSTOMFUNCTION_GUIINIT OnGuiInitCustom

Var MainDialog
Var HeroBar
Var HeroIcon
Var HeroIconH
Var HeroWord
Var InstallBtn
Var InstallBtnBg
Var InstallBmpOff
Var InstallBmpOn
Var PathField
Var PathFillTop
Var PathBrdT
Var PathBrdB
Var PathBrdL
Var PathBrdR
Var BrdBtnT
Var BrdBtnB
Var BrdBtnL
Var BrdBtnR
Var BrowseBtn
Var DeskChk
Var AutoChk
Var AgreeChk
Var AgreeText
Var AgreeLink
Var CustomToggle
Var CustomOpen
Var CustomChevron
Var ChevFont
Var AgreeState
Var FinishDialog
Var FinishTitle
Var FinishPath
Var FinishBtn
Var FinishBtnBg
Var BodyFont
Var MidFont
Var BigFont
Var ScaleX
Var ScaleY
Var DeskState
Var AutoState
Var BtnMin
Var BtnClose
Var CapFont

; ---------------- 页面 ----------------
Page custom MainPage MainPageLeave

!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

!insertmacro MUI_PAGE_INIT
!insertmacro MUI_PAGE_FUNCTION_FULLWINDOW

!define MUI_PAGE_CUSTOMFUNCTION_SHOW InstFilesShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstFilesLeave
!insertmacro MUI_PAGE_INSTFILES

Page custom FinishPage

; ---------------- 共用函数 ----------------
; 画布高度（对话框单位）：收起协议区 / 展开安装路径
; 画布高度与蓝色区域高度（蓝色 : 下方内容 ≈ 6 : 4）
!define CANVAS_COMPACT  240
!define CANVAS_EXPANDED 292
!define BLUE_COMPACT    147
!define BLUE_EXPANDED   147
!define ROW_Y_COMPACT   221
!define ROW_Y_EXPANDED  270

; $0 = 画布高度（对话框单位）：收紧外窗并同步页面对话框尺寸
; 无边框窗口下外窗客户区与画布 1:1 对应，不再做标题栏高度补偿，保证蓝:内容比例精确
Function ApplyCanvasHeight
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $3 $0
  StrCpy $0 331
  Call UX
  StrCpy $2 $1
  StrCpy $0 $3
  Call UY
  StrCpy $3 $1
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i $2, i $3, i 0x0006)'
  System::Call 'user32::SetWindowPos(p $MainDialog, p0, i0, i0, i r2, i r3, i 0x0006)'
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 按对话框单位重新定位一个控件（HDL 传句柄变量，X/Y/W/H 可传变量）
!macro PLACE_CTL HDL X Y W HH
  StrCpy $3 ${X}
  IntOp $3 $3 * $ScaleX
  IntOp $3 $3 / 1000
  StrCpy $4 ${Y}
  IntOp $4 $4 * $ScaleY
  IntOp $4 $4 / 1000
  StrCpy $6 ${W}
  IntOp $6 $6 * $ScaleX
  IntOp $6 $6 / 1000
  StrCpy $7 ${HH}
  IntOp $7 $7 * $ScaleY
  IntOp $7 $7 / 1000
  System::Call 'user32::SetWindowPos(p ${HDL}, p 0, i $3, i $4, i $6, i $7, i 0x0014)'
!macroend

; $0 = 协议行 Y（对话框单位）：整行跟随画布高度移动
Function LayoutBottomRow
  StrCpy $R2 $0
  !insertmacro PLACE_CTL $AgreeChk 10 $R2 10 10
  !insertmacro PLACE_CTL $AgreeText 26 $R2 40 12
  !insertmacro PLACE_CTL $AgreeLink 64 $R2 130 12
  !insertmacro PLACE_CTL $CustomToggle 236 $R2 70 12
  StrCpy $R3 $R2
  IntOp $R3 $R3 + 2
  !insertmacro PLACE_CTL $CustomChevron 309 $R3 12 12
FunctionEnd

; 生成圆角矩形位图：$0 = 宽(px)，$1 = 高(px)，$2 = 底色(BGR)，$3 = 圆角直径(px)
; 输出 $4 = HBITMAP；圆角外区域填成窗口底色，避免露出黑边
Function MakeRoundBitmap
  Push $0
  Push $1
  Push $2
  Push $3
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  System::Call 'user32::GetDC(p 0) p .r5'
  System::Call 'gdi32::CreateCompatibleDC(p $5) p .r6'
  System::Call 'gdi32::CreateCompatibleBitmap(p $5, i $0, i $1) p .r7'
  System::Call 'gdi32::SelectObject(p $6, p $7) p .r8'
  System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i $0, i $1, i $3, i $3) p .r9'
  System::Call 'user32::GetSysColor(i 15) i .r3'
  System::Call 'gdi32::CreateSolidBrush(i $3) p .r3'
  System::Call 'gdi32::CreateRectRgn(i 0, i 0, i $0, i $1) p .r8'
  System::Call 'gdi32::FillRgn(p $6, p $8, p $3) i .r0'
  System::Call 'gdi32::DeleteObject(p $8)'
  System::Call 'gdi32::DeleteObject(p $3)'
  System::Call 'gdi32::CreateSolidBrush(i $2) p .r3'
  System::Call 'gdi32::FillRgn(p $6, p $9, p $3) i .r1'
  System::Call 'gdi32::DeleteObject(p $3)'
  System::Call 'gdi32::DeleteObject(p $9)'
  System::Call 'gdi32::SelectObject(p $6, p $8)'
  System::Call 'gdi32::DeleteDC(p $6)'
  System::Call 'user32::ReleaseDC(p 0, p $5)'
  StrCpy $4 $7
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; $0 = 1 表示已勾选协议：切换安装按钮的位图与文字颜色
Function SetInstallState
  ${If} $0 = 1
    SendMessage $InstallBtnBg 0x0172 0 $InstallBmpOn
    SetCtlColors $InstallBtn "${CLR_WHITE}" "${CLR_BLUE}"
  ${Else}
    SendMessage $InstallBtnBg 0x0172 0 $InstallBmpOff
    SetCtlColors $InstallBtn "${CLR_BTN_OFFTXT}" "${CLR_BTN_OFF}"
  ${EndIf}
  System::Call 'user32::InvalidateRect(p $InstallBtnBg, p 0, i 1)'
  System::Call 'user32::InvalidateRect(p $InstallBtn, p 0, i 1)'
FunctionEnd

; 大图标留给任务栏/Alt-Tab；小图标清空，标题栏左上角不显示图标
Function ApplyWindowIcon
  Push $0
  Push $1
  Push $2
  System::Call 'user32::GetSystemMetrics(i 11) i .r0'
  System::Call 'user32::GetSystemMetrics(i 12) i .r1'
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\app.ico", i 1, i r0, i r1, i 0x10) p .r2'
  SendMessage $HWNDPARENT ${WM_SETICON} 1 $2
  SendMessage $HWNDPARENT ${WM_SETICON} 0 0
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function OnGuiInitCustom
  Call FixWindowStyle
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:"
  Call TintCaption
FunctionEnd

; 无边框窗口：去掉整个系统标题栏（图标与最小化/最大化/关闭改由自定义控件承担）
Function FixWindowStyle
  System::Call 'user32::GetWindowLong(p $HWNDPARENT, i -16) i .r0'
  IntOp $0 $0 & 0xFF3BFFFF ; 清除 WS_CAPTION(0x00C00000) 与 WS_THICKFRAME(0x00040000)
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i r0)'
  ; Windows 11 圆角（Win10 不支持时静默失败）
  System::Call '*(&i4 2) p .r4'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, p r4, i 4)'
  System::Free $r4
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i0, i0, i 0x0027)'
FunctionEnd

; 标题栏染色（页面显示时重复调用，防止被重置）
Function TintCaption
  System::Call '*(&i4 ${CLR_CAPTION}) p .r4'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, p r4, i 4)'
  System::Free $r4
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p0, i0, i0, i0, i0, i 0x0027)'
FunctionEnd

; 从页面对话框（331u x 193u）实测对话框单位到像素的比例（千分比）
Function MeasureScale
  System::Alloc 16
  Pop $0
  System::Call 'user32::GetWindowRect(p $MainDialog, p $0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Free $0
  IntOp $1 $3 - $1
  IntOp $2 $4 - $2
  IntOp $ScaleX $1 * 1000
  IntOp $ScaleX $ScaleX / 331
  IntOp $ScaleY $2 * 1000
  IntOp $ScaleY $ScaleY / 193
FunctionEnd

; $0(对话框单位) → $1(像素，横向)
Function UX
  IntOp $1 $0 * $ScaleX
  IntOp $1 $1 / 1000
FunctionEnd

; $0(对话框单位) → $1(像素，纵向)
Function UY
  IntOp $1 $0 * $ScaleY
  IntOp $1 $1 / 1000
FunctionEnd

Function CleanChrome
  ShowWindow $mui.Button.Next ${SW_HIDE}
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ShowWindow $mui.Button.Cancel ${SW_HIDE}
  ShowWindow $mui.Branding.Background ${SW_HIDE}
  ShowWindow $mui.Branding.Text ${SW_HIDE}
  ShowWindow $mui.Line.Standard ${SW_HIDE}
  ; MUI 页面切换会重新显示品牌文字与按钮，直接移出窗口外（移动不会被重置）
  System::Call 'user32::SetWindowPos(p $mui.Branding.Text, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Branding.Background, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Line.Standard, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Next, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Back, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  System::Call 'user32::SetWindowPos(p $mui.Button.Cancel, p0, i -3000, i -3000, i0, i0, i 0x0005)'
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:"
  Call TintCaption
  Call FixWindowStyle
  Call HideHeaderStrip
FunctionEnd

; MUI 头部区域控件（背景/标题/副标题/图标/分割线）位于主窗口顶部且带 SS_NOTIFY，
; 透明显示但会吞掉自定义标题栏按钮的点击，把它们全部移出屏幕。
; 页面自身控件都在内层对话框中，不受影响。
Function HideHeaderStrip
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  System::Alloc 16
  Pop $2
  System::Alloc 16
  Pop $3
  System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r2)'
  System::Call '*$2(i .r4, i .r5)'
  System::Call 'user32::GetWindow(p $HWNDPARENT, i 5) p .r0'
HideHeaderStrip_loop:
  IntCmp $0 0 HideHeaderStrip_done
  ; 跳过对话框窗口（内层页面对话框也是主窗口顶部子控件，不能动）
  System::Call 'user32::GetClassName(p r0, t .r1, i 32)'
  StrCmp $1 "#32770" HideHeaderStrip_next 0
  System::Call 'user32::GetWindowRect(p r0, p r3)'
  System::Call '*$3(i .r1, i .r1)'
  IntOp $1 $1 - $5
  IntCmp $1 120 HideHeaderStrip_hide HideHeaderStrip_hide HideHeaderStrip_next
HideHeaderStrip_hide:
  System::Call 'user32::SetWindowPos(p r0, p0, i -3000, i -3000, i0, i0, i 0x0005)'
HideHeaderStrip_next:
  System::Call 'user32::GetWindow(p r0, i 2) p .r0'
  Goto HideHeaderStrip_loop
HideHeaderStrip_done:
  System::Free $2
  System::Free $3
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; 从提取到临时目录的 .ico 加载指定像素尺寸的图标，结果放栈顶
Function LoadHeroIcon
  Exch $0
  Push $1
  Push $2
  StrCpy $2 $0
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\app.ico", i 1, i r2, i r2, i 0x10) p .r0'
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; 自定义标题栏按钮：最小化 / 关闭（无边框窗口的系统标题栏已移除）
Function BtnMinClick
  System::Call 'user32::ShowWindow(p $HWNDPARENT, i 6)' ; SW_MINIMIZE
FunctionEnd

Function BtnCloseClick
  SendMessage $HWNDPARENT 0x0010 0 0 ; WM_CLOSE
FunctionEnd

; 蓝色头图窗口过程（System 回调）：WM_NCHITTEST 返回 HTCAPTION 交给系统原生拖动，
; 其余消息转发原窗口过程。$6/$7/$8 = 标题/图标/背景的原过程，$R9 = 回调句柄
Function HeroWndProc
  StrCpy $R0 ""
  ${If} $2 = 0x0084           ; WM_NCHITTEST
    Push 2                    ; HTCAPTION
  ${Else}
    ${If} $1 = $HeroBar
      StrCpy $5 $8
    ${ElseIf} $1 = $HeroIcon
      StrCpy $5 $7
    ${Else}
      StrCpy $5 $6
    ${EndIf}
    System::Call 'user32::CallWindowProc(p $5, p r1, i r2, p r3, p r4) p .r5'
    Push $5
  ${EndIf}
  System::Call $R9            ; 以栈顶值作为回调返回值退出
FunctionEnd

; ---------------- 1. 主页面 ----------------
Function MainPage
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1044
  Pop $MainDialog
  nsDialogs::SetRTL $(^RTL)
  Call CleanChrome
  Call MeasureScale
  StrCpy $0 ${CANVAS_COMPACT}
  Call ApplyCanvasHeight
  InitPluginsDir
  File "/oname=$PLUGINSDIR\app.ico" "${INSTALLERICON}"
  Call ApplyWindowIcon

  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BigFont "Microsoft YaHei UI" "-20" "700"

  ; 顶部蓝色头图（先建图标与文字，最后建背景，保证背景在最底层）
  ${NSD_CreateIcon} 143u 38u 44u 44u ""
  Pop $HeroIcon
  StrCpy $0 44
  Call UX
  Push $1
  Call LoadHeroIcon
  Pop $HeroIconH
  SendMessage $HeroIcon 0x0170 $HeroIconH 0
  SetCtlColors $HeroIcon "${CLR_BLUE}" "${CLR_BLUE}"
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 86u 331u 22u "${PRODUCTNAME}"
  Pop $HeroWord
  SendMessage $HeroWord ${WM_SETFONT} $BigFont 0
  SetCtlColors $HeroWord "${CLR_WHITE}" "${CLR_BLUE}"

  ; 大按钮：圆角位图打底 + 文字静态控件叠加（普通 STATIC 铺色不受窗口区域裁剪，圆角只能靠位图）
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_BITMAP}|${SS_NOTIFY}" 0 110u 172u 111u 24u ""
  Pop $InstallBtnBg
  ${NSD_OnClick} $InstallBtnBg InstallBtnClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 114u 174u 103u 20u "立即安装"
  Pop $InstallBtn
  SendMessage $InstallBtn ${WM_SETFONT} $MidFont 0
  ${NSD_OnClick} $InstallBtn InstallBtnClick
  StrCpy $0 111
  Call UX
  StrCpy $R6 $1
  StrCpy $0 24
  Call UY
  StrCpy $R7 $1
  StrCpy $0 10
  Call UX
  StrCpy $R8 $1
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BTN_OFF_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  StrCpy $InstallBmpOff $4
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BLUE_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  StrCpy $InstallBmpOn $4
  StrCpy $0 0
  Call SetInstallState
  StrCpy $AgreeState 0

  ; 自定义安装区域：路径框顶边固定 221u（与收起态协议行同位），保证按钮上下间隙恒为 25u
  ; 边框用四条 1u 灰条拼出，中间完整留给编辑控件：无重叠窗口，点击直接落到编辑框，
  ; 可正常定位光标编辑；单行 EDIT 会在控件高度内自动垂直居中文字
  ${NSD_CreateLabel} 10u 221u 270u 1u ""
  Pop $PathBrdT
  ${NSD_CreateLabel} 10u 238u 270u 1u ""
  Pop $PathBrdB
  ${NSD_CreateLabel} 10u 221u 1u 18u ""
  Pop $PathBrdL
  ${NSD_CreateLabel} 279u 221u 1u 18u ""
  Pop $PathBrdR
  ${NSD_OnClick} $PathBrdT PathBorderClick
  ${NSD_OnClick} $PathBrdB PathBorderClick
  ${NSD_OnClick} $PathBrdL PathBorderClick
  ${NSD_OnClick} $PathBrdR PathBorderClick
  ; 单行 EDIT 在此环境下顶部对齐文字（不自动垂直居中）：控件整体下移 2u 让字形落在行中间，
  ; 上方 2u 空隙用白色补条填满（与编辑框同色无缝），点击补条同样聚焦编辑框
  ${NSD_CreateLabel} 11u 222u 268u 2u ""
  Pop $PathFillTop
  ${NSD_OnClick} $PathFillTop PathBorderClick
  nsDialogs::CreateControl EDIT "${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${ES_LEFT}|${ES_AUTOHSCROLL}" 0 11u 224u 268u 14u "$INSTDIR"
  Pop $PathField
  SendMessage $PathField ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PathField "${CLR_DARK}" "${CLR_WHITE}"
  StrCpy $0 5
  Call UX
  SendMessage $PathField 0x00D3 1 $1    ; EM_SETMARGINS：左填充随 DPI 缩放（EC_LEFTMARGIN）
  ; 浏览按钮：无背景文字 + 四条 1u 灰条描边
  ${NSD_CreateLabel} 284u 221u 36u 1u ""
  Pop $BrdBtnT
  ${NSD_CreateLabel} 284u 238u 36u 1u ""
  Pop $BrdBtnB
  ${NSD_CreateLabel} 284u 221u 1u 18u ""
  Pop $BrdBtnL
  ${NSD_CreateLabel} 319u 221u 1u 18u ""
  Pop $BrdBtnR
  ${NSD_OnClick} $BrdBtnT BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnB BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnL BrowseInstallDirectory
  ${NSD_OnClick} $BrdBtnR BrowseInstallDirectory
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 285u 222u 34u 16u "浏览"
  Pop $BrowseBtn
  SendMessage $BrowseBtn ${WM_SETFONT} $BodyFont 0
  SetCtlColors $BrowseBtn "${CLR_DARK}" "${CLR_BTN_FILL}"
  ${NSD_OnClick} $BrowseBtn BrowseInstallDirectory
  SetCtlColors $PathBrdT "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdB "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdL "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathBrdR "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $PathFillTop "${CLR_WHITE}" "${CLR_WHITE}"
  SetCtlColors $BrdBtnT "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnB "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnL "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"
  SetCtlColors $BrdBtnR "${CLR_FIELD_BORDER}" "${CLR_FIELD_BORDER}"

  ${NSD_CreateCheckbox} 10u 252u 105u 11u "创建桌面快捷方式"
  Pop $DeskChk
  SendMessage $DeskChk ${WM_SETFONT} $BodyFont 0
  SendMessage $DeskChk ${BM_SETCHECK} ${BST_CHECKED} 0
  ${NSD_CreateCheckbox} 120u 252u 100u 11u "开机自动启动"
  Pop $AutoChk
  SendMessage $AutoChk ${WM_SETFONT} $BodyFont 0

  ; 底部协议与折叠开关（初始为收起状态，整行贴近按钮）
  ${NSD_CreateCheckbox} 10u ${ROW_Y_COMPACT}u 10u 10u ""
  Pop $AgreeChk
  ${NSD_OnClick} $AgreeChk AgreeClick
  ${NSD_CreateLabel} 26u ${ROW_Y_COMPACT}u 40u 12u "阅读并同意"
  Pop $AgreeText
  SendMessage $AgreeText ${WM_SETFONT} $BodyFont 0
  SetCtlColors $AgreeText "${CLR_GRAY}" ""
  ${NSD_OnClick} $AgreeText AgreeToggle
  ${NSD_CreateLabel} 64u ${ROW_Y_COMPACT}u 130u 12u "服务协议、隐私保护指引"
  Pop $AgreeLink
  SendMessage $AgreeLink ${WM_SETFONT} $BodyFont 0
  SetCtlColors $AgreeLink "${CLR_BLUE}" ""
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_RIGHT}|${SS_NOTIFY}" 0 236u ${ROW_Y_COMPACT}u 70u 12u "自定义安装"
  Pop $CustomToggle
  SendMessage $CustomToggle ${WM_SETFONT} $BodyFont 0
  SetCtlColors $CustomToggle "${CLR_DARK}" ""
  ${NSD_OnClick} $CustomToggle CustomToggleClick
  ; 折叠箭头：系统图标字体 Segoe MDL2 Assets 的 ChevronDown/Up（U+E70D/E70E），
  ; 字形比正文字体符号更宽更规整；与文字拆成两个控件以便单独指定字体
  ; y 取 ROW_Y_COMPACT + 2：字形小、顶部对齐，整体下移与文字视觉居中
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_NOTIFY}" 0 309u 223u 12u 12u "${CHEVRON_DOWN}"
  Pop $CustomChevron
  CreateFont $ChevFont "Segoe MDL2 Assets" "-8" "400"
  SendMessage $CustomChevron ${WM_SETFONT} $ChevFont 0
  SetCtlColors $CustomChevron "${CLR_DARK}" ""
  ${NSD_OnClick} $CustomChevron CustomToggleClick
  StrCpy $CustomOpen 0

  ShowWindow $PathField ${SW_HIDE}
  ShowWindow $PathFillTop ${SW_HIDE}
  ShowWindow $PathBrdT ${SW_HIDE}
  ShowWindow $PathBrdB ${SW_HIDE}
  ShowWindow $PathBrdL ${SW_HIDE}
  ShowWindow $PathBrdR ${SW_HIDE}
  ShowWindow $BrowseBtn ${SW_HIDE}
  ShowWindow $BrdBtnT ${SW_HIDE}
  ShowWindow $BrdBtnB ${SW_HIDE}
  ShowWindow $BrdBtnL ${SW_HIDE}
  ShowWindow $BrdBtnR ${SW_HIDE}
  ShowWindow $DeskChk ${SW_HIDE}
  ShowWindow $AutoChk ${SW_HIDE}

  ; 标题栏右侧自绘按钮：最小化 / 关闭（必须先于头图创建，nsDialogs 后创建的控件在底层）
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 279u 2u 24u 16u "−"
  Pop $BtnMin
  SendMessage $BtnMin ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnMin "${CLR_WHITE}" "${CLR_BLUE}"
  ${NSD_OnClick} $BtnMin BtnMinClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 303u 2u 26u 16u "×"
  Pop $BtnClose
  SendMessage $BtnClose ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnClose "${CLR_WHITE}" "${CLR_BLUE}"
  ${NSD_OnClick} $BtnClose BtnCloseClick

  ; 头图背景（最后创建，位于最底层）；高度约为收起态画布的一半
  ${NSD_CreateLabel} 0u 0u 331u 147u ""
  Pop $HeroBar
  SetCtlColors $HeroBar "${CLR_BLUE}" "${CLR_BLUE}"

  ; 子类化蓝色头图三件套，使蓝色区域按住即可拖动无边框窗口（原过程存 $6/$7/$8）
  System::Get "(p .r1, i .r2, p .r3, p .r4) psR0"
  Pop $R9
  System::Call 'user32::SetWindowLongPtr(p $HeroIcon, i -4, p rR9) p .r7'
  System::Call 'user32::SetWindowLongPtr(p $HeroWord, i -4, p rR9) p .r6'
  System::Call 'user32::SetWindowLongPtr(p $HeroBar, i -4, p rR9) p .r8'

  nsDialogs::Show
  System::Call 'user32::DestroyIcon(p rHeroIconH)'
FunctionEnd

Function InstallBtnClick
  ${If} $AgreeState = 1
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${BM_CLICK} 0 0
  ${EndIf}
FunctionEnd

Function AgreeClick
  SendMessage $AgreeChk ${BM_GETCHECK} 0 0 $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $AgreeState 1
  ${Else}
    StrCpy $AgreeState 0
  ${EndIf}
  StrCpy $0 $AgreeState
  Call SetInstallState
FunctionEnd

; 点击“阅读并同意”文字等同于点勾选框
Function AgreeToggle
  SendMessage $AgreeChk ${BM_CLICK} 0 0
FunctionEnd

Function CustomToggleClick
  ${If} $CustomOpen = 1
    StrCpy $CustomOpen 0
    ShowWindow $PathField ${SW_HIDE}
    ShowWindow $PathFillTop ${SW_HIDE}
    ShowWindow $PathBrdT ${SW_HIDE}
    ShowWindow $PathBrdB ${SW_HIDE}
    ShowWindow $PathBrdL ${SW_HIDE}
    ShowWindow $PathBrdR ${SW_HIDE}
    ShowWindow $BrowseBtn ${SW_HIDE}
    ShowWindow $BrdBtnT ${SW_HIDE}
    ShowWindow $BrdBtnB ${SW_HIDE}
    ShowWindow $BrdBtnL ${SW_HIDE}
    ShowWindow $BrdBtnR ${SW_HIDE}
    ShowWindow $DeskChk ${SW_HIDE}
    ShowWindow $AutoChk ${SW_HIDE}
    StrCpy $0 ${ROW_Y_COMPACT}
    Call LayoutBottomRow
    StrCpy $0 ${CANVAS_COMPACT}
    Call ApplyCanvasHeight
    SendMessage $CustomToggle ${WM_SETTEXT} 0 "STR:自定义安装"
    SendMessage $CustomChevron ${WM_SETTEXT} 0 "STR:${CHEVRON_DOWN}"
  ${Else}
    StrCpy $CustomOpen 1
    StrCpy $0 ${CANVAS_EXPANDED}
    Call ApplyCanvasHeight
    StrCpy $0 ${ROW_Y_EXPANDED}
    Call LayoutBottomRow
    ShowWindow $PathField ${SW_SHOW}
    ShowWindow $PathFillTop ${SW_SHOW}
    ShowWindow $PathBrdT ${SW_SHOW}
    ShowWindow $PathBrdB ${SW_SHOW}
    ShowWindow $PathBrdL ${SW_SHOW}
    ShowWindow $PathBrdR ${SW_SHOW}
    ShowWindow $BrowseBtn ${SW_SHOW}
    ShowWindow $BrdBtnT ${SW_SHOW}
    ShowWindow $BrdBtnB ${SW_SHOW}
    ShowWindow $BrdBtnL ${SW_SHOW}
    ShowWindow $BrdBtnR ${SW_SHOW}
    ShowWindow $DeskChk ${SW_SHOW}
    ShowWindow $AutoChk ${SW_SHOW}
    SendMessage $CustomToggle ${WM_SETTEXT} 0 "STR:默认安装"
    SendMessage $CustomChevron ${WM_SETTEXT} 0 "STR:${CHEVRON_UP}"
  ${EndIf}
FunctionEnd

; 点击路径框边框条时把焦点交给编辑框，光标放到末尾
Function PathBorderClick
  System::Call 'user32::SetFocus(p $PathField)'
  SendMessage $PathField ${EM_SETSEL} 0 -1
FunctionEnd

Function MainPageLeave
  ${NSD_GetText} $PathField $0
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
  SendMessage $DeskChk ${BM_GETCHECK} 0 0 $DeskState
  SendMessage $AutoChk ${BM_GETCHECK} 0 0 $AutoState
  ; 后续页面沿用展开后的画布高度
  StrCpy $0 ${CANVAS_EXPANDED}
  Call ApplyCanvasHeight
FunctionEnd

Function BrowseInstallDirectory
  ${NSD_GetText} $PathField $0
  nsDialogs::SelectFolderDialog "选择 ${PRODUCTNAME} 的安装文件夹" $0
  Pop $1
  ${If} $1 != error
    SendMessage $PathField ${WM_SETTEXT} 0 "STR:$1"
  ${EndIf}
FunctionEnd

; ---------------- 2. 安装进度页（仿 TIM 安装器：品牌角标 + 居中大图标 + 标语 + 底部通栏进度条） ----------------
; 进度不读原生进度条（NSIS 只在每个 Section 结束时推进它，视觉上会一顿一顿），
; 由安装脚本在关键节点调用 ${PROGRESS_STEP} 指定百分比与状态文字。
!define CLR_PAGE       0xF7F8FC
!define CLR_TRACK      0xE7EAF0
!define CLR_PAGETEXT   0x1F2329
!define CLR_PAGESUB    0x8A9099
!define CLR_PAGESTATUS 0x6B7280

Var BrandFont
Var PageBg
Var PageBrandIcon
Var PageBrandName
Var PageTitle
Var PageSub
Var PageTrack
Var PageFill
Var PagePercent
Var PageStatus
Var PageDoneBg
Var PageDoneText
Var PageDoneBmp
Var PageSeamless
Var PageBarX
Var PageBarY
Var PageBarW
Var PageBarH

; 以内层对话框为父窗口创建 STATIC；$R0 = 内层对话框句柄，结果句柄放在 $R1
!macro PAGE_STATIC STYLE TEXT
  System::Call 'user32::CreateWindowEx(i 0, t "Static", t "${TEXT}", i ${STYLE}, i $7, i $8, i $9, i $2, p $R0, p 0, p 0, p 0) p .R1'
!macroend

; 对话框单位 → 像素：$7 = X，$8 = Y
!macro PAGE_POS XU YU
  StrCpy $0 ${XU}
  Call UX
  StrCpy $7 $1
  StrCpy $0 ${YU}
  Call UY
  StrCpy $8 $1
!macroend

; 对话框单位 → 像素：$9 = 宽，$2 = 高
!macro PAGE_SIZE WU HU
  StrCpy $0 ${WU}
  Call UX
  StrCpy $9 $1
  StrCpy $0 ${HU}
  Call UY
  StrCpy $2 $1
!macroend

; 安装脚本里的一步：${PCT} = 0..100，${TEXT} = 左下角状态文字（留空表示不改）
!macro PROGRESS_STEP PCT TEXT
  StrCpy $0 ${PCT}
  StrCpy $1 "${TEXT}"
  Call ProgressApply
!macroend

Function InstFilesShow
  Call muiPageLoadFullWindow
  Call CleanChrome

  ; MUI 已在进页前取好内层对话框与原生控件的句柄
  StrCpy $R0 $mui.InstFilesPage

  ; 以客户区宽度反推对话框单位 → 像素比例（被动模式下窗口默认只有 193u，先补齐到 292u）
  System::Alloc 16
  Pop $0
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p $0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Free $0
  IntOp $ScaleX $3 - $1
  IntOp $ScaleX $ScaleX * 1000
  IntOp $ScaleX $ScaleX / 331
  StrCpy $ScaleY $ScaleX

  StrCpy $0 292
  Call ApplyCanvasHeight
  StrCpy $0 331
  Call UX
  StrCpy $R6 $1
  StrCpy $0 292
  Call UY
  StrCpy $R7 $1
  System::Call 'user32::SetWindowPos(p $R0, p 0, i 0, i 0, i $R6, i $R7, i 0x0004)'

  InitPluginsDir
  File "/oname=$PLUGINSDIR\app.ico" "${INSTALLERICON}"

  ; MUI 自带的进度条、状态文字、日志和“显示详情”都不进入本页设计
  ShowWindow $mui.InstFilesPage.ProgressBar ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Text ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Log ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.ShowLogButton ${SW_HIDE}

  CreateFont $BigFont "Microsoft YaHei UI" "-22" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  CreateFont $BrandFont "Microsoft YaHei UI" "-12" "700"

  ; 页面底色（压到最底层，不能盖住其它控件）
  !insertmacro PAGE_POS 0 0
  !insertmacro PAGE_SIZE 331 292
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageBg $R1
  SetCtlColors $PageBg "${CLR_PAGE}" "${CLR_PAGE}"
  System::Call 'user32::SetWindowPos(p $PageBg, p 1, i 0, i 0, i 0, i 0, i 0x0013)'

  ; 左上角品牌角标：小图标 + 产品名
  !insertmacro PAGE_POS 18 12
  !insertmacro PAGE_SIZE 13 13
  Push $9
  Call LoadHeroIcon
  Pop $R2
  !insertmacro PAGE_STATIC 0x50000003 ""
  SendMessage $R1 0x0170 $R2 0
  StrCpy $PageBrandIcon $R1
  SetCtlColors $PageBrandIcon "${CLR_PAGE}" "${CLR_PAGE}"
  !insertmacro PAGE_POS 35 14
  !insertmacro PAGE_SIZE 150 13
  !insertmacro PAGE_STATIC 0x50000000 "${PRODUCTNAME}"
  StrCpy $PageBrandName $R1
  SendMessage $PageBrandName ${WM_SETFONT} $BrandFont 0
  SetCtlColors $PageBrandName "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 居中大图标
  !insertmacro PAGE_POS 141 52
  !insertmacro PAGE_SIZE 56 56
  Push $9
  Call LoadHeroIcon
  Pop $R2
  !insertmacro PAGE_STATIC 0x50000003 ""
  SendMessage $R1 0x0170 $R2 0
  SetCtlColors $R1 "${CLR_PAGE}" "${CLR_PAGE}"

  ; 主标语 / 副标语
  !insertmacro PAGE_POS 0 136
  !insertmacro PAGE_SIZE 331 28
  !insertmacro PAGE_STATIC 0x50000001 "全新视觉升级"
  StrCpy $PageTitle $R1
  SendMessage $PageTitle ${WM_SETFONT} $BigFont 0
  SetCtlColors $PageTitle "${CLR_PAGETEXT}" "${CLR_PAGE}"

  !insertmacro PAGE_POS 0 168
  !insertmacro PAGE_SIZE 331 14
  !insertmacro PAGE_STATIC 0x50000001 "全新视觉体验，高效协同办公"
  StrCpy $PageSub $R1
  SendMessage $PageSub ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageSub "${CLR_PAGESUB}" "${CLR_PAGE}"

  ; 进度条：轨道 + 填充（填充后建，压住轨道）
  !insertmacro PAGE_POS 10 258
  !insertmacro PAGE_SIZE 311 3
  StrCpy $PageBarX $7
  StrCpy $PageBarY $8
  StrCpy $PageBarW $9
  StrCpy $PageBarH $2
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageTrack $R1
  SetCtlColors $PageTrack "${CLR_TRACK}" "${CLR_TRACK}"
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageFill $R1
  SetCtlColors $PageFill "${CLR_BLUE}" "${CLR_BLUE}"
  System::Call 'user32::SetWindowPos(p $PageFill, p0, i $PageBarX, i $PageBarY, i 0, i $PageBarH, i 0x0014)'

  ; 左下角状态文字（自绘，安装脚本用 ${PROGRESS_STEP} 更新）
  !insertmacro PAGE_POS 10 268
  !insertmacro PAGE_SIZE 268 13
  !insertmacro PAGE_STATIC 0x50000000 ""
  StrCpy $PageStatus $R1
  SendMessage $PageStatus ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PageStatus "${CLR_PAGESTATUS}" "${CLR_PAGE}"

  ; 右下角百分比
  !insertmacro PAGE_POS 278 268
  !insertmacro PAGE_SIZE 43 13
  !insertmacro PAGE_STATIC 0x50000002 "0%"
  StrCpy $PagePercent $R1
  SendMessage $PagePercent ${WM_SETFONT} $BodyFont 0
  SetCtlColors $PagePercent "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 顶部关闭按钮：控件 ID 取 IDCANCEL(2)，点击走安装器的取消流程
  !insertmacro PAGE_POS 303 2
  !insertmacro PAGE_SIZE 26 16
  !insertmacro PAGE_STATIC 0x50000301 "×"
  SendMessage $R1 ${WM_SETFONT} $CapFont 0
  SetCtlColors $R1 "${CLR_PAGETEXT}" "${CLR_PAGE}"

  ; 完成态按钮：圆角蓝底 + 白字，盖在 MUI 的“下一步”按钮正上方；
  ; 两层 STATIC 都不带 SS_NOTIFY，点击会穿透到下面真正的按钮（由 MUI 切到下一步）
  StrCpy $0 111
  Call UX
  StrCpy $R6 $1
  StrCpy $0 24
  Call UY
  StrCpy $R7 $1
  StrCpy $0 10
  Call UX
  StrCpy $R8 $1
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BLUE_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  StrCpy $PageDoneBmp $4
  !insertmacro PAGE_POS 110 214
  !insertmacro PAGE_SIZE 111 24
  !insertmacro PAGE_STATIC 0x5000000E ""
  StrCpy $PageDoneBg $R1
  SendMessage $PageDoneBg 0x0172 0 $PageDoneBmp
  !insertmacro PAGE_POS 110 214
  !insertmacro PAGE_SIZE 111 24
  !insertmacro PAGE_STATIC 0x50000201 "立即体验"
  StrCpy $PageDoneText $R1
  SendMessage $PageDoneText ${WM_SETFONT} $MidFont 0
  SetCtlColors $PageDoneText "${CLR_WHITE}" "${CLR_BLUE}"
  ShowWindow $PageDoneBg ${SW_HIDE}
  ShowWindow $PageDoneText ${SW_HIDE}

  StrCpy $0 3
  StrCpy $1 "正在准备安装"
  Call ProgressApply
FunctionEnd

; $0 = 0..100 进度；$1 = 左下角状态文字（空字符串表示保持不变）
Function ProgressApply
  ${If} $0 > 100
    StrCpy $0 100
  ${EndIf}
  ${If} $0 < 0
    StrCpy $0 0
  ${EndIf}
  Push $2
  StrCpy $2 "$0%"
  SendMessage $PagePercent ${WM_SETTEXT} 0 "STR:$2"
  IntOp $2 $PageBarW * $0
  IntOp $2 $2 / 100
  System::Call 'user32::SetWindowPos(p $PageFill, p0, i $PageBarX, i $PageBarY, i $2, i $PageBarH, i 0x0014)'
  ${If} $1 != ""
    SendMessage $PageStatus ${WM_SETTEXT} 0 "STR:$1"
  ${EndIf}
  Pop $2
FunctionEnd

; 安装结束：补到 100% 并切到完成态，露出“立即体验”按钮（点击交给 MUI 的下一步按钮）
Function InstFilesDone
  StrCpy $0 100
  StrCpy $1 ""
  Call ProgressApply
  ${If} $PassiveMode = 1
    Return
  ${EndIf}
  StrCpy $PageSeamless 1
  SendMessage $PageTitle ${WM_SETTEXT} 0 "STR:安装完成"
  SendMessage $PageSub ${WM_SETTEXT} 0 "STR:点击下方按钮完成并启动应用"
  SendMessage $PageStatus ${WM_SETTEXT} 0 "STR:感谢使用 ${PRODUCTNAME}"
  ShowWindow $PageDoneBg ${SW_SHOW}
  ShowWindow $PageDoneText ${SW_SHOW}
  GetDlgItem $R5 $HWNDPARENT 1
  SendMessage $R5 ${WM_SETTEXT} 0 "STR:"
  SendMessage $R5 ${WM_SETFONT} $BodyFont 0
  !insertmacro PAGE_POS 110 214
  !insertmacro PAGE_SIZE 111 24
  System::Call 'user32::SetWindowPos(p $R5, p0, i $7, i $8, i $9, i $2, i 0x0014)'
  ShowWindow $R5 5
FunctionEnd

Function InstFilesLeave
FunctionEnd

; ---------------- 3. 完成页 ----------------
Function FinishPage
  ; 进度页点“立即体验”后直接收尾：创建快捷方式 / 自启动并启动应用，然后跳过完成页
  ${If} $PageSeamless = 1
    ${If} $DeskState = ${BST_CHECKED}
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
    Call WriteAutoStart
    Call RunMainBinary
    Abort
  ${EndIf}
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1044
  Pop $FinishDialog
  nsDialogs::SetRTL $(^RTL)
  Call CleanChrome
  StrCpy $0 331
  Call UX
  StrCpy $2 $1
  StrCpy $0 ${CANVAS_EXPANDED}
  Call UY
  System::Call 'user32::SetWindowPos(p $FinishDialog, p0, i0, i0, i $2, i $1, i 0x0006)'

  CreateFont $BodyFont "Microsoft YaHei UI" "-11" "400"
  CreateFont $MidFont "Microsoft YaHei UI" "-13" "700"
  CreateFont $BigFont "Microsoft YaHei UI" "-20" "700"

  ${NSD_CreateIcon} 143u 38u 44u 44u ""
  Pop $HeroIcon
  StrCpy $0 44
  Call UX
  Push $1
  Call LoadHeroIcon
  Pop $HeroIconH
  SendMessage $HeroIcon 0x0170 $HeroIconH 0
  SetCtlColors $HeroIcon "${CLR_BLUE}" "${CLR_BLUE}"
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 86u 331u 22u "${PRODUCTNAME}"
  Pop $HeroWord
  SendMessage $HeroWord ${WM_SETFONT} $BigFont 0
  SetCtlColors $HeroWord "${CLR_WHITE}" "${CLR_BLUE}"

  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}" 0 0u 195u 331u 20u "安装完成"
  Pop $FinishTitle
  SendMessage $FinishTitle ${WM_SETFONT} $BigFont 0
  SetCtlColors $FinishTitle "${CLR_DARK}" ""

  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_LEFT}|0x00004000" 0 10u 227u 311u 12u "已安装到：$INSTDIR"
  Pop $FinishPath
  SendMessage $FinishPath ${WM_SETFONT} $BodyFont 0
  SetCtlColors $FinishPath "${CLR_GRAY}" ""

  ; 完成页按钮：同样用圆角位图打底 + 文字叠加
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_BITMAP}|${SS_NOTIFY}" 0 110u 251u 111u 22u ""
  Pop $FinishBtnBg
  ${NSD_OnClick} $FinishBtnBg FinishBtnClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 114u 253u 103u 18u "立即体验"
  Pop $FinishBtn
  SendMessage $FinishBtn ${WM_SETFONT} $MidFont 0
  SetCtlColors $FinishBtn "${CLR_WHITE}" "${CLR_BLUE}"
  ${NSD_OnClick} $FinishBtn FinishBtnClick
  StrCpy $0 111
  Call UX
  StrCpy $R6 $1
  StrCpy $0 22
  Call UY
  StrCpy $R7 $1
  StrCpy $0 9
  Call UX
  StrCpy $R8 $1
  StrCpy $0 $R6
  StrCpy $1 $R7
  StrCpy $2 ${CLR_BLUE_GDI}
  StrCpy $3 $R8
  Call MakeRoundBitmap
  SendMessage $FinishBtnBg 0x0172 0 $4

  ; 标题栏右侧自绘按钮：最小化 / 关闭（必须先于头图创建，nsDialogs 后创建的控件在底层）
  CreateFont $CapFont "Microsoft YaHei UI" "-13" "400"
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 279u 2u 24u 16u "−"
  Pop $BtnMin
  SendMessage $BtnMin ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnMin "${CLR_WHITE}" "${CLR_BLUE}"
  ${NSD_OnClick} $BtnMin BtnMinClick
  nsDialogs::CreateControl STATIC "${WS_CHILD}|${WS_VISIBLE}|${SS_CENTER}|${SS_CENTERIMAGE}|${SS_NOTIFY}" 0 303u 2u 26u 16u "×"
  Pop $BtnClose
  SendMessage $BtnClose ${WM_SETFONT} $CapFont 0
  SetCtlColors $BtnClose "${CLR_WHITE}" "${CLR_BLUE}"
  ${NSD_OnClick} $BtnClose BtnCloseClick

  ; 蓝色头图最后创建，垫底（NSIS 后创建的控件在底层）
  ${NSD_CreateLabel} 0u 0u 331u 147u ""
  Pop $HeroBar
  SetCtlColors $HeroBar "${CLR_BLUE}" "${CLR_BLUE}"

  ; 与主页面相同：子类化头图使完成页也能拖动窗口（复用主页面创建的回调 $R9）
  System::Call 'user32::SetWindowLongPtr(p $HeroIcon, i -4, p rR9) p .r7'
  System::Call 'user32::SetWindowLongPtr(p $HeroWord, i -4, p rR9) p .r6'
  System::Call 'user32::SetWindowLongPtr(p $HeroBar, i -4, p rR9) p .r8'

  nsDialogs::Show
  System::Call 'user32::DestroyIcon(p rHeroIconH)'
FunctionEnd

Function FinishBtnClick
  ${If} $DeskState = ${BST_CHECKED}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}
  Call WriteAutoStart
  Call RunMainBinary
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${BM_CLICK} 0 0
FunctionEnd

Function WriteAutoStart
  ; 旧版 ASCII 产品名写入的自启动项指向旧目录，安装新版时删除，避免开机启动失败
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TokenStation"
  ${If} $AutoState = ${BST_CHECKED}
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  ${Else}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}
FunctionEnd

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ; 界面已去掉开始菜单选择页，使用产品名作为快捷方式文件夹
  StrCpy $AppStartMenuFolder "${PRODUCTNAME}"

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${INSTALLDIRNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${INSTALLDIRNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${INSTALLDIRNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${INSTALLDIRNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${INSTALLDIRNAME}"
    !endif

    Call RestorePreviousInstallLocation
    ; 旧版把中文产品名当目录名，恢复回来时改写成英文目录
    StrLen $0 "${PRODUCTNAME}"
    StrCpy $1 $INSTDIR "" -$0
    ${If} $1 == "${PRODUCTNAME}"
      StrCpy $INSTDIR "$LOCALAPPDATA\${INSTALLDIRNAME}"
    ${EndIf}
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ; If downgrading
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

Section WebView2
  !insertmacro PROGRESS_STEP 5 "正在检查运行环境"
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
  !insertmacro PROGRESS_STEP 20 "正在准备安装目录"
SectionEnd

Section Install
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  DetailPrint "正在准备安装目录"
  !insertmacro PROGRESS_STEP 25 "正在准备安装目录"

  ; Copy main executable
  DetailPrint "正在复制程序文件"
  !insertmacro PROGRESS_STEP 35 "正在复制程序文件"
  File "${MAINBINARYSRCPATH}"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}
  !insertmacro PROGRESS_STEP 72 "正在复制程序文件"

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}
  !insertmacro PROGRESS_STEP 82 "正在写入运行环境"

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  !insertmacro PROGRESS_STEP 88 "正在注册组件"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  StrCpy $AppStartMenuFolder "${PRODUCTNAME}"
  !insertmacro PROGRESS_STEP 94 "正在创建快捷方式"
  Call CreateOrUpdateStartMenuShortcut

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  !insertmacro PROGRESS_STEP 98 "正在完成收尾工作"

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${Else}
    ; 图形界面：切到“安装完成”状态并露出“立即体验”按钮
    Call InstFilesDone
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    StrCpy $AppStartMenuFolder "${PRODUCTNAME}"
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
