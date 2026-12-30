import Editor, { type OnMount } from '@monaco-editor/react';
import { useEffect, useRef, useState } from 'react';
import type { DatabaseEngine } from '../../types/engine';
import { toStringIndex } from '../../utils/position';
import { monaco } from './monaco-setup';

type CodeEditor = Parameters<OnMount>[0];

interface QueryEditorProps {
  engine: DatabaseEngine;
  value: string;
  onChange: (value: string) => void;
  /** Receives the text to run. */
  onRun: (text: string) => void;
  /** Receives the text to analyze: a measured plan with index advice. */
  onAnalyze: (text: string) => void;
  /** Receives the text to format. */
  onFormat: (text: string) => void;
  fontSize: number;
  wordWrap: boolean;
  /** Where to mark a mistake, as reported by PostgreSQL. */
  error: { message: string; position: number } | undefined;
}

const LANGUAGES: Record<DatabaseEngine, string> = { postgres: 'pgsql', mongodb: 'json' };
const MARKER_OWNER = 'qlens';

export function QueryEditor({ engine, value, onChange, onRun, onAnalyze, onFormat, fontSize, wordWrap, error }: QueryEditorProps) {
  const [editor, setEditor] = useState<CodeEditor>();

  // Monaco keeps the shortcut it was given when it started, so the shortcut reads the
  // latest onRun from here instead of capturing the first one.
  const latestOnRun = useRef(onRun);
  const latestOnAnalyze = useRef(onAnalyze);
  const latestOnFormat = useRef(onFormat);
  useEffect(() => {
    latestOnRun.current = onRun;
    latestOnAnalyze.current = onAnalyze;
    latestOnFormat.current = onFormat;
  }, [onRun, onAnalyze, onFormat]);

  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    monaco.editor.setModelMarkers(model, MARKER_OWNER, error ? [createMarker(model, error)] : []);
  }, [editor, engine, error]);

  function handleMount(mounted: CodeEditor) {
    mounted.addAction({
      id: 'run-query',
      label: 'Run query',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      // Read from the editor, not from React state: right after a paste, React may not have
      // rendered yet and its copy of the text would be the old one.
      run: () => latestOnRun.current(mounted.getValue()),
    });
    mounted.addAction({
      id: 'analyze-query',
      label: 'Analyze query',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
      run: () => latestOnAnalyze.current(mounted.getValue()),
    });
    mounted.addAction({
      id: 'format-query',
      label: 'Format query',
      keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
      run: () => latestOnFormat.current(mounted.getValue()),
    });
    setEditor(mounted);
  }

  return (
    <Editor
      // One model per engine, so each keeps its own undo history.
      path={engine === 'postgres' ? 'query.sql' : 'command.json'}
      language={LANGUAGES[engine]}
      value={value}
      onChange={(next) => onChange(next ?? '')}
      onMount={handleMount}
      theme="qlens-dark"
      loading={<p className="text-muted">Loading the editor</p>}
      options={{
        ariaLabel: engine === 'postgres' ? 'SQL query' : 'MongoDB command',
        automaticLayout: true,
        fontSize,
        fontFamily: "'JetBrains Mono Variable', 'Cascadia Mono', Consolas, monospace",
        fontLigatures: false,
        wordWrap: wordWrap ? 'on' : 'off',
        minimap: { enabled: false },
        renderLineHighlight: 'line',
        lineNumbersMinChars: 3,
        scrollBeyondLastLine: false,
        tabSize: 2,
        padding: { top: 12, bottom: 12 },
        fixedOverflowWidgets: true,
      }}
    />
  );
}

function createMarker(model: monaco.editor.ITextModel, error: { message: string; position: number }) {
  const start = model.getPositionAt(toStringIndex(model.getValue(), error.position));
  const word = model.getWordAtPosition(start);
  return {
    severity: monaco.MarkerSeverity.Error,
    message: error.message,
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: start.lineNumber,
    endColumn: word?.endColumn ?? start.column + 1,
  };
}
