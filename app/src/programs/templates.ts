// Starter programs offered when making a new one.
import type { Program } from '../tesellia';

export interface ProgramTemplate {
  id: string;
  title: string;
  hint: string;
  language: Program['language'];
  source: string;
  css?: string;
}

export const PROGRAM_TEMPLATES: ProgramTemplate[] = [
  {
    id: 'blank-react',
    title: 'Blank (React)',
    hint: 'an empty component to write your own',
    language: 'jsx',
    source: `import { useData } from 'tesellia';

// Your program: a React component. useData(key, initial) keeps a value with the card.
// Libraries you can import: react, chart.js/auto, d3, three, matter-js, mathjs, katex.
export default function App() {
  return <div></div>;
}
`,
  },
  {
    id: 'blank-html',
    title: 'Blank (HTML)',
    hint: 'an empty page to write your own',
    language: 'html',
    source: `<!-- Your program: HTML, CSS and <script type="module">.
     import { getData, setData, ready } from 'tesellia' keeps values with the card. -->
`,
  },
  {
    id: 'counter',
    title: 'Counter',
    hint: 'React component with saved state',
    language: 'jsx',
    source: `import { useData } from 'tesellia';

// A React component; useData keeps its value with the card.
export default function App() {
  const [count, setCount] = useData('count', 0);
  return (
    <div className="counter">
      <button onClick={() => setCount((c) => c - 1)}>−</button>
      <output>{count}</output>
      <button onClick={() => setCount((c) => c + 1)}>+</button>
    </div>
  );
}
`,
    css: `.counter { display: flex; gap: 12px; align-items: center; font-size: 22px; }
.counter button { width: 2em; height: 2em; border: 1px solid var(--muted); background: none; color: inherit; cursor: pointer; }
.counter output { min-width: 2ch; text-align: center; font-variant-numeric: tabular-nums; }`,
  },
  {
    id: 'chart',
    title: 'Chart',
    hint: 'chart.js line chart from editable numbers',
    language: 'jsx',
    source: `import { useEffect, useRef } from 'react';
import Chart from 'chart.js/auto';
import { useData } from 'tesellia';

export default function App() {
  const [values, setValues] = useData('values', '3, 7, 4, 9, 12, 8');
  const canvas = useRef(null);
  useEffect(() => {
    const data = values.split(',').map(Number).filter((n) => !Number.isNaN(n));
    const chart = new Chart(canvas.current, {
      type: 'line',
      data: { labels: data.map((_, i) => i + 1), datasets: [{ label: 'Values', data, tension: 0.3 }] },
      options: { animation: false },
    });
    return () => chart.destroy();
  }, [values]);
  return (
    <div>
      <input value={values} onChange={(e) => setValues(e.target.value)} style={{ width: '100%' }} />
      <canvas ref={canvas} height="160" />
    </div>
  );
}
`,
  },
  {
    id: 'cube',
    title: '3D scene',
    hint: 'three.js with orbit controls',
    language: 'jsx',
    source: `import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(3, 2, 4);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
document.body.appendChild(renderer.domElement);
const cube = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), new THREE.MeshNormalMaterial());
scene.add(cube);
const controls = new OrbitControls(camera, renderer.domElement);

function resize() {
  const w = document.body.clientWidth, h = Math.max(220, w * 0.6);
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => {
  cube.rotation.y += 0.01;
  controls.update();
  renderer.render(scene, camera);
});
`,
    css: 'body { padding: 0; overflow: hidden; } canvas { display: block; }',
  },
  {
    id: 'physics',
    title: 'Physics',
    hint: 'matter-js falling boxes (click to add)',
    language: 'jsx',
    source: `import { Engine, Render, Runner, Bodies, Composite } from 'matter-js';

const engine = Engine.create();
const width = document.body.clientWidth, height = 280;
const render = Render.create({ element: document.body, engine, options: { width, height, wireframes: false, background: 'transparent' } });
Composite.add(engine.world, [
  Bodies.rectangle(width / 2, height + 20, width, 40, { isStatic: true }),
  ...Array.from({ length: 8 }, (_, i) => Bodies.rectangle(60 + i * 40, 20 - i * 30, 30, 30)),
]);
render.canvas.addEventListener('click', (e) => Composite.add(engine.world, Bodies.circle(e.offsetX, e.offsetY, 14)));
Render.run(render);
Runner.run(Runner.create(), engine);
`,
    css: 'body { padding: 0; } canvas { display: block; cursor: crosshair; }',
  },
  {
    id: 'calculator',
    title: 'Calculator',
    hint: 'mathjs expressions, units and history',
    language: 'jsx',
    source: `import { useState } from 'react';
import { evaluate, format } from 'mathjs';
import { useData } from 'tesellia';

export default function App() {
  const [expr, setExpr] = useState('2 inch to cm');
  const [history, setHistory] = useData('history', []);
  let result = '';
  try { result = expr.trim() ? format(evaluate(expr), { precision: 10 }) : ''; } catch (e) { result = e.message; }
  return (
    <form onSubmit={(e) => { e.preventDefault(); setHistory([{ expr, result }, ...history].slice(0, 20)); }}>
      <input value={expr} onChange={(e) => setExpr(e.target.value)} style={{ width: '100%', fontSize: 16 }} />
      <p className="result">= {result}</p>
      <ul>{history.map((h, i) => <li key={i}>{h.expr} = <b>{h.result}</b></li>)}</ul>
    </form>
  );
}
`,
    css: '.result { font-size: 20px; } ul { padding-left: 1em; color: var(--muted); }',
  },
  {
    id: 'bars',
    title: 'd3 chart',
    hint: 'd3 bar chart with transitions',
    language: 'jsx',
    source: `import * as d3 from 'd3';

const data = d3.range(12).map(() => Math.round(Math.random() * 90 + 10));
const width = document.body.clientWidth, height = 220;
const svg = d3.select('body').append('svg').attr('width', width).attr('height', height);
const x = d3.scaleBand().domain(d3.range(data.length)).range([0, width]).padding(0.15);
const y = d3.scaleLinear().domain([0, 100]).range([height, 0]);
svg.selectAll('rect').data(data).join('rect')
  .attr('x', (_, i) => x(i)).attr('width', x.bandwidth())
  .attr('y', height).attr('height', 0).attr('fill', 'var(--accent)')
  .transition().duration(800).attr('y', (d) => y(d)).attr('height', (d) => height - y(d));
`,
  },
  {
    id: 'formula',
    title: 'Formula',
    hint: 'live KaTeX preview',
    language: 'jsx',
    source: `import katex from 'katex';
import { useData } from 'tesellia';

export default function App() {
  const [tex, setTex] = useData('tex', 'e^{i\\\\pi} + 1 = 0');
  const html = katex.renderToString(tex, { throwOnError: false, displayMode: true });
  return (
    <div>
      <link rel="stylesheet" href="tesellia-program://lib/katex.css" />
      <textarea value={tex} onChange={(e) => setTex(e.target.value)} rows={2} style={{ width: '100%' }} />
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
`,
  },
  {
    id: 'html',
    title: 'HTML page',
    hint: 'plain HTML, CSS and script',
    language: 'html',
    source: `<h2>Hello</h2>
<p>Clicked <b id="n">0</b> times.</p>
<button id="b">Click</button>
<script type="module">
  import { getData, setData, ready } from 'tesellia';
  await ready;
  const show = () => (document.getElementById('n').textContent = getData('clicks') ?? 0);
  document.getElementById('b').onclick = () => { setData('clicks', (getData('clicks') ?? 0) + 1); show(); };
  show();
</script>
`,
  },
];
