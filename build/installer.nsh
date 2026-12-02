!macro customRemoveFiles
  ${if} ${isUpdated}
    StrCpy $R8 "$INSTDIR.data-keep"
    IfFileExists "$R8\*.*" 0 +2
      Abort "发现上次升级保留的数据目录 $R8，已中止覆盖以保护数据。"

    StrCpy $R9 "0"
    ClearErrors
    Rename "$INSTDIR\data" "$R8"
    ${IfNot} ${Errors}
      StrCpy $R9 "1"
    ${EndIf}
    ClearErrors

    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${If} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      ${If} $R9 == "1"
        CreateDirectory "$INSTDIR"
        Rename "$R8" "$INSTDIR\data"
      ${EndIf}
      Abort "Can't rename old application files. Data was restored."
    ${EndIf}

    CreateDirectory "$INSTDIR"
    ${If} $R9 == "1"
      Rename "$R8" "$INSTDIR\data"
      ${If} ${Errors}
        Abort "Data was preserved at $R8. Please move it back to $INSTDIR\data."
      ${EndIf}
    ${EndIf}
  ${else}
    SetOutPath $TEMP
    FindFirst $R8 $R9 "$INSTDIR\*.*"
    ${DoWhile} $R8 != ""
      ${If} $R9 != "."
      ${AndIf} $R9 != ".."
      ${AndIf} $R9 != "data"
        ClearErrors
        Delete "$INSTDIR\$R9"
        RMDir /r "$INSTDIR\$R9"
      ${EndIf}
      FindNext $R8 $R9
    ${Loop}
    FindClose $R8
    RMDir "$INSTDIR"
  ${endif}
!macroend
