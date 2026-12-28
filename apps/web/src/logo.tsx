// The logo: Today's three rings (rings.tsx: the same order, colours, spacing, flat ends and faint track) around a tick, with an
// arrow flying out. Drawn as shapes, words too, so it needs no font and is sharp at any size. public/logo.svg is the same
// drawing for use elsewhere, and public/logo-mark.svg, the tab icon, is the rings alone with heavier lines.
import React from 'react';

// Today's rings show the tick as well, when all of them are full.
const ROCKET = 'M511 35L420 71L447 87L478 70L460 101L472 122Z';
export const TICK = 'M284 223L314 253L366 202';

export const Logo = () => <svg className="brand-mark" viewBox="140 24 1886 384" aria-hidden="true">
  <circle className="logo-ring logo-track logo-green" cx="324" cy="225" r="167"/><path className="logo-ring logo-green" d="M475.4 154.4A167 167 0 1 1 386.6 70.2"/>
  <circle className="logo-ring logo-track logo-coral" cx="324" cy="225" r="134"/><path className="logo-ring logo-coral" d="M445.4 168.4A134 134 0 1 1 374.2 100.8"/>
  <circle className="logo-ring logo-track logo-cyan" cx="324" cy="225" r="101"/><path className="logo-ring logo-cyan" d="M415.5 182.3A101 101 0 1 1 361.8 131.4"/>
  <path className="logo-arrow" d={ROCKET}/><path className="logo-tick" d={TICK}/>
  <g className="logo-word"><path d="M688 108V243A50.5 50.5 0 0 1 587 243V247M929.5 103V312M1272 162C1262 136 1243 123 1218 123C1188 123 1165 138 1165 163C1165 192 1194 199 1222 207C1252 215 1276 226 1276 254C1276 281 1250 295 1220 295C1186 295 1164 280 1155 253M1359 117V256Q1359 290 1392 290H1418M1316 175H1417M1456 155V242A52 52 0 0 0 1560 242M1560 155V312M1740 101V312M1811 155V312"/><circle cx="809" cy="233" r="61"/><circle cx="992" cy="233" r="61"/><circle cx="1677" cy="233" r="61"/><circle cx="1936" cy="233" r="61"/><circle className="logo-dot" cx="1811" cy="116" r="26"/></g>
</svg>;
