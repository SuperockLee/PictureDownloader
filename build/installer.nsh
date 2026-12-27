; 安装器本地化：中文系统上开始菜单与桌面快捷方式用中文名，其他语言保持 PictureDownloader。
; electron-builder 的 nsis.shortcutName 只支持固定字符串，所以关闭它自动创建快捷方式，
; 由这里在 customInstall 里按系统语言自行创建、在卸载时按两种名字都清理。

!ifdef BUILD_UNINSTALLER
  ; 卸载器只需清理快捷方式
  !macro customUnInstall
    Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    Delete "$SMPROGRAMS\图片下载器.lnk"
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    Delete "$DESKTOP\图片下载器.lnk"
  !macroend
!else
  !macro customInstall
    Call L10nCreateShortcuts
  !macroend

  Function L10nCreateShortcuts
    ; 先看安装器自身语言（electron-builder 已按系统语言自动选择）
    StrCmp $LANGUAGE 2052 l10n_chinese
    StrCmp $LANGUAGE 1028 l10n_chinese
    ; 再兜底读 Windows 安装语言，兼容界面语言为英文但区域为中文的系统
    ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Control\Nls\Language" "InstallLanguage"
    StrCmp $0 "0804" l10n_chinese
    StrCmp $0 "0404" l10n_chinese
    StrCmp $0 "0c04" l10n_chinese
    StrCmp $0 "1004" l10n_chinese
    Goto l10n_english

    l10n_chinese:
      StrCpy $R9 "图片下载器"
      ; 设置>应用 里的条目名称也跟随语言
      WriteRegStr SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" DisplayName "图片下载器 ${VERSION}"
      Goto l10n_create

    l10n_english:
      StrCpy $R9 "${SHORTCUT_NAME}"

    l10n_create:
      CreateDirectory "$SMPROGRAMS"
      Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      Delete "$SMPROGRAMS\图片下载器.lnk"
      Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
      Delete "$DESKTOP\图片下载器.lnk"
      CreateShortCut "$SMPROGRAMS\$R9.lnk" "$INSTDIR\${PRODUCT_FILENAME}.exe"
      CreateShortCut "$DESKTOP\$R9.lnk" "$INSTDIR\${PRODUCT_FILENAME}.exe"
  FunctionEnd
!endif
