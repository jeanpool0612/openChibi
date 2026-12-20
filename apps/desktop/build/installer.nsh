; Chibi Desk — Personalización del instalador NSIS (Chibi Games)

!macro customHeader
  BrandingText "Chibi Desk v${VERSION} · Chibi Games"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Instalación de Chibi Desk"
  !define MUI_WELCOMEPAGE_TEXT "Bienvenido a Chibi Desk, tu compañero de escritorio con IA 100 % local.$\r$\n$\r$\nCreado por Jeanpool Figueroa · Chibi Games.$\r$\n$\r$\nHaz clic en Siguiente para continuar."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customFinishPage
  Var ChibiFinishLinkProfile
  Var ChibiFinishLinkRepo

  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    SetOutPath "$INSTDIR"
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "$1"
    ${if} $0 != "ok"
    ${andIf} $0 != "fallback"
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $1'
    ${endif}
  FunctionEnd

  Function ChibiOpenGitHubProfile
    Pop $0
    ExecShell "open" "https://github.com/jeanpool0612"
  FunctionEnd

  Function ChibiOpenGitHubRepo
    Pop $0
    ExecShell "open" "https://github.com/jeanpool0612/openChibi"
  FunctionEnd

  Function ChibiFinishPageShow
    ${NSD_CreateLink} 120u 132u 195u 12u "GitHub de Chibi Games (github.com/jeanpool0612)"
    Pop $ChibiFinishLinkProfile
    SetCtlColors $ChibiFinishLinkProfile 1D4ED8 FFFFFF
    ${NSD_OnClick} $ChibiFinishLinkProfile ChibiOpenGitHubProfile

    ${NSD_CreateLink} 120u 148u 195u 12u "Repositorio del proyecto (openChibi en GitHub)"
    Pop $ChibiFinishLinkRepo
    SetCtlColors $ChibiFinishLinkRepo 1D4ED8 FFFFFF
    ${NSD_OnClick} $ChibiFinishLinkRepo ChibiOpenGitHubRepo
  FunctionEnd

  !define MUI_FINISHPAGE_TITLE "Instalación completada"
  !define MUI_FINISHPAGE_TEXT "Chibi Desk se ha instalado correctamente en tu equipo.$\r$\n$\r$\nHaz clic en Terminar para cerrar el asistente."
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Ejecutar Chibi Desk"
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ChibiFinishPageShow
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "Publisher" "Chibi Games"
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "HelpLink" "https://github.com/jeanpool0612"
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "URLInfoAbout" "https://github.com/jeanpool0612/openChibi"
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "URLUpdateInfo" "https://github.com/jeanpool0612/openChibi/releases"
!macroend
