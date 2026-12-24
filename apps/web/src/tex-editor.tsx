import React, {useEffect, useRef} from 'react';
import {basicSetup} from 'codemirror';
import {EditorState} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';
import {HighlightStyle, StreamLanguage, syntaxHighlighting} from '@codemirror/language';
import {stex} from '@codemirror/legacy-modes/mode/stex';
import {tags} from '@lezer/highlight';

// CodeMirror 6 + the stex mode, with a dark theme and TeX colors.
const theme = [
  EditorView.theme({
    '&': {height: '100%', fontSize: '14px', color: '#e2e8f2', backgroundColor: '#151c28'},
    '.cm-scroller': {fontFamily: '"SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace', lineHeight: '1.75'},
    '.cm-content': {padding: '18px 0', caretColor: '#96e5d2'},
    '.cm-line': {padding: '0 20px 0 14px'},
    '.cm-cursor, .cm-dropCursor': {borderLeftColor: '#96e5d2', borderLeftWidth: '2px'},
    '.cm-gutters': {backgroundColor: '#151c28', color: '#8e9db2', borderRight: '1px solid #2d394b', paddingLeft: '8px'},
    '.cm-activeLine': {backgroundColor: '#202d40', boxShadow: 'inset 2px 0 #78cdbc'},
    '.cm-activeLineGutter': {backgroundColor: '#26384c', color: '#d8fff4', fontWeight: '600'},
    '.cm-selectionBackground': {backgroundColor: '#304d6c'},
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {backgroundColor: '#335b82'},
    '.cm-content ::selection': {backgroundColor: '#335b82'},
    '.cm-selectionMatch': {backgroundColor: '#284b4a', outline: '1px solid #5b9e91'},
    '&.cm-focused .cm-matchingBracket': {backgroundColor: '#365960', color: '#ffffff', outline: '1px solid #8ce2d0'},
    '.cm-searchMatch': {backgroundColor: '#594a28', outline: '1px solid #d4ad54'},
    '.cm-searchMatch.cm-searchMatch-selected': {backgroundColor: '#735627', outline: '2px solid #ffe29a'},
    '.cm-panels': {backgroundColor: '#202b3a', color: '#e2e8f2'},
    '.cm-textfield': {backgroundColor: '#151c28', color: '#e2e8f2', border: '1px solid #596d88', borderRadius: '4px'},
    '.cm-button': {background: '#304057', color: '#edf4ff', border: '1px solid #596d88', borderRadius: '4px'},
    '.cm-tooltip': {backgroundColor: '#253247', color: '#e2e8f2', border: '1px solid #516581'},
    '&.cm-focused': {outline: 'none'},
  }, {dark: true}),
  syntaxHighlighting(HighlightStyle.define([
    {tag: tags.tagName, color: '#8bd5f2'},
    {tag: tags.keyword, color: '#c6b1ff'},
    {tag: [tags.atom, tags.number, tags.bool], color: '#f3c98b'},
    {tag: [tags.string, tags.special(tags.string)], color: '#a6dfb5'},
    {tag: [tags.variableName, tags.special(tags.variableName)], color: '#efb4d9'},
    {tag: [tags.bracket, tags.punctuation], color: '#c4d0e3'},
    {tag: tags.operator, color: '#91e1d0'},
    {tag: tags.comment, color: '#a5b3c8', fontStyle: 'italic'},
    {tag: tags.invalid, color: '#ffb2b9', textDecoration: 'underline wavy #e98897'},
  ])),
];

type Props = {value: string; readOnly?: boolean; onChange: (v: string) => void; onSave: (doc: string) => void; onCursor: (line: number, col: number) => void; jump?: {from: number; to: number; n: number} | null};
export function TexEditor({value, readOnly = false, onChange, onSave, onCursor, jump}: Props) {
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const cb = useRef({onChange, onSave, onCursor}); cb.current = {onChange, onSave, onCursor};
  useEffect(() => {
    view.current = new EditorView({parent: host.current!, state: EditorState.create({doc: value, extensions: [
      basicSetup, StreamLanguage.define(stex), EditorView.lineWrapping, theme,
      EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
      keymap.of([{key: 'Mod-s', preventDefault: true, run: v => { cb.current.onSave(v.state.doc.toString()); return true; }}]), // the live doc, not a possibly stale React copy
      EditorView.updateListener.of(u => {
        if (u.docChanged) cb.current.onChange(u.state.doc.toString());
        if (u.docChanged || u.selectionSet) { const pos = u.state.selection.main.head, line = u.state.doc.lineAt(pos); cb.current.onCursor(line.number, pos - line.from + 1); }
      }),
    ]})});
    return () => view.current?.destroy();
  }, [readOnly]);
  // A new document from outside (load, regenerate, switching files) replaces the editor's text.
  useEffect(() => { const v = view.current; if (v && v.state.doc.toString() !== value) v.dispatch({changes: {from: 0, to: v.state.doc.length, insert: value}}); }, [value]);
  useEffect(() => { const v = view.current; if (v && jump) { v.dispatch({selection: {anchor: jump.from, head: jump.to}, effects: EditorView.scrollIntoView(jump.from, {y: 'center'})}); v.focus(); } }, [jump?.n]);
  return <div className="fo-editor" ref={host}/>;
}
