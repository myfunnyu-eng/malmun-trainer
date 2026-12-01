// src/app.jsx → app.js 변환 (JSX를 일반 자바스크립트로). 실행: node build.js
const ts = require('typescript'); const fs = require('fs'); const path = require('path');
const src = fs.readFileSync(path.join(__dirname, 'src/app.jsx'), 'utf8');
const r = ts.transpileModule(src, { reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2019 } });
if (r.diagnostics.length) { r.diagnostics.forEach(d => console.error(ts.flattenDiagnosticMessageText(d.messageText, '\n'))); process.exit(1); }
fs.writeFileSync(path.join(__dirname, 'app.js'), '/* 자동 생성 파일: src/app.jsx 를 수정한 뒤 node build.js 로 다시 만드세요 */\n' + r.outputText);
console.log('app.js built');
