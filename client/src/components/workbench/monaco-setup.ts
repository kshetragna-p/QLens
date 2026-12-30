import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/editor/editor.api';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/pgsql/register';
import 'monaco-editor/languages/features/json/register';

// @monaco-editor/react downloads Monaco from a public CDN by default. Using the installed
// package keeps QLens working offline. Only the two languages it needs are included.
self.MonacoEnvironment = {
  getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()),
};
loader.config({ monaco });

// Matches the QLens surfaces in index.css. There is one theme, a dark one.
monaco.editor.defineTheme('qlens-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: '7ea6dc' },
    { token: 'operator', foreground: 'b5bcc7' },
    { token: 'string', foreground: '9fcf9b' },
    { token: 'number', foreground: 'd7b77a' },
    { token: 'comment', foreground: '6b7380', fontStyle: 'italic' },
    { token: 'predefined', foreground: 'c6a3e0' },
    { token: 'string.key.json', foreground: '9cc3ea' },
    { token: 'string.value.json', foreground: '9fcf9b' },
  ],
  colors: {
    'editor.background': '#16191e',
    'editorGutter.background': '#16191e',
    'editor.lineHighlightBackground': '#1d2026',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#4b525e',
    'editorLineNumber.activeForeground': '#9ba3af',
    'editor.selectionBackground': '#2f5a8f88',
    'editorCursor.foreground': '#7ea6dc',
    'editorIndentGuide.background1': '#262a31',
    'editorWidget.background': '#1d2026',
    'editorWidget.border': '#3c424d',
    'editorSuggestWidget.background': '#1d2026',
    'editorSuggestWidget.selectedBackground': '#2a2f37',
  },
});

export { monaco };
