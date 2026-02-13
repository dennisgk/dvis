import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import Editor from "@monaco-editor/react";

export type MonacoCodeEditorHandle = {
  getValue: () => string;
  setValue: (value: string) => void;
  focus: () => void;
};

type Props = {
  language: string;
  initialValue: string;
  onDirtyChange?: () => void;
  onValueChange?: (value: string) => void;
  height?: string;
  autoHeight?: boolean;
  minHeight?: number;
  passThroughWheel?: boolean;
  onMountEditor?: (editor: any, monaco: any) => void;
};

const MonacoCodeEditor = forwardRef<MonacoCodeEditorHandle, Props>(
  (
    {
      language,
      initialValue,
      onDirtyChange,
      onValueChange,
      height = "360px",
      autoHeight,
      minHeight = 160,
      passThroughWheel,
      onMountEditor,
    },
    ref,
  ) => {
    const editorRef = useRef<any>(null);
    const skipChangeRef = useRef(false);
    const [dynamicHeight, setDynamicHeight] = useState<string>(height);

    const onMount = (editor: any, monaco: any) => {
      editorRef.current = editor;
      editor.updateOptions({
        insertSpaces: true,
        tabSize: 2,
        detectIndentation: false,
        eol: "\n",
      });
      skipChangeRef.current = true;
      editor.setValue(initialValue ?? "");
      editor.onDidChangeModelContent(() => {
        if (skipChangeRef.current) {
          skipChangeRef.current = false;
          return;
        }
        onDirtyChange?.();
        onValueChange?.(editor.getValue());
        if (autoHeight) {
          const h = editor.getContentHeight();
          const next = Math.max(h, minHeight);
          setDynamicHeight(`${next}px`);
        }
      });
      skipChangeRef.current = false;
      if (autoHeight) {
        const h = editor.getContentHeight();
        const next = Math.max(h, minHeight);
        setDynamicHeight(`${next}px`);
      }
      onMountEditor?.(editor, monaco);
    };

    useEffect(() => {
      if (!editorRef.current) return;
      const next = initialValue ?? "";
      const current = editorRef.current.getValue?.() ?? "";
      if (current !== next) {
        skipChangeRef.current = true;
        editorRef.current.setValue?.(next);
      }
    }, [initialValue]);

    useImperativeHandle(
      ref,
      () => ({
        getValue: () => editorRef.current?.getValue?.() ?? "",
        setValue: (value: string) => editorRef.current?.setValue?.(value ?? ""),
        focus: () => editorRef.current?.focus?.(),
      }),
      [],
    );

    return (
      <Editor
        height={autoHeight ? dynamicHeight : height}
        defaultLanguage={language}
        theme="vs-dark"
        onMount={onMount}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: "on",
          tabSize: 2,
          insertSpaces: true,
          detectIndentation: false,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          scrollbar: {
            vertical: autoHeight ? "hidden" : "auto",
            handleMouseWheel: passThroughWheel ? false : true,
          },
        }}
      />
    );
  },
);

MonacoCodeEditor.displayName = "MonacoCodeEditor";

export default MonacoCodeEditor;
