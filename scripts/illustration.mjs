// Original two-tone landscape for the masthead. Regenerate with
// node scripts/illustration.mjs. No generator or animation runs in the page.
import { readFile, writeFile } from 'node:fs/promises';

const ink = '#153f33';
const fir = '#345d47';
const sage = '#78907a';
const mist = '#c5cfb9';
const paper = '#f7f4e9';
const ember = '#db532a';
let state = 4807;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
const f = n => Math.round(n * 10) / 10;
const path = (d, fill, extra = '') => `<path fill="${fill}" d="${d}"${extra}/>`;
const stroke = (d, color, width) => path(d, 'none', ` stroke="${color}" stroke-width="${width}"`);

// Each half of a bough has a rising tip and a broken, drooping lower edge.
function conifer(id, width, height) {
  let d = 'M0 0 1.4 87 .7 101H-1.3L-.8 41Z';
  for (const sign of [-1, 1]) {
    for (let y = 4; y < height; y += 2 + random() * 4) {
      const w = sign * (.8 + width * (.25 * Math.sqrt(y / 90) + .75 * y / 90) * (.45 + random() * .7));
      const h = Math.abs(w) * (.25 + random() * .5) + 3;
      d += `M0 ${f(y)}Q${f(w * .68)} ${f(y + h)} ${f(w)} ${f(y + h * .8)}`;
      for (let j = 5; j > 0; j--) {
        const t = j / 5;
        d += `L${f(w * t)} ${f(y + h * (.47 + t * .47) + random() * 3.9)} ${f(w * (t - .18))} ${f(y + h * t * .7 + 1.8)}`;
      }
      d += `L0 ${f(y + 4)}Z`;
    }
  }
  return `<g id="tree${id}"><path d="${d}"/></g>`;
}
function tree(x, y, h, type) {
  return `<use href="#tree${type}" transform="translate(${f(x)} ${f(y - h)}) scale(${(h / 100).toFixed(3)})"/>`;
}

// Sample the ridge so the trees always meet the ground, even at small scales.
function ridge(points, color, depth, spacing, hatch = false) {
  let d = '';
  let forest = '';
  let next = points[0][0];
  for (let j = 1; j < points.length; j++) {
    const [a, b] = points[j - 1];
    const [c, e] = points[j];
    for (let x = a; x < c; x += 3) {
      const y = b + (x - a) / (c - a) * (e - b) + (random() - .5) * 2;
      d += `${d ? 'L' : 'M'}${x} ${f(y)}`;
      if (depth && x >= next) {
        const height = depth * (.24 + random() * .9);
        forest += tree(x, y + height * .12, height, Math.floor(random() * 3));
        next = x + spacing * (.5 + random());
      }
    }
  }
  d += 'V218H' + points[0][0] + 'Z';
  return `<g fill="${color}">${path(d, color)}${hatch ? path(d, 'url(#etch)') : ''}${forest}</g>`;
}

const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 204" fill="none">
<defs>
  ${conifer(0,18,82)}${conifer(1,13,78)}${conifer(2,21,90)}
  <pattern id="etch" width="4" height="4" patternTransform="rotate(33)" patternUnits="userSpaceOnUse"><path d="M0 0v4" stroke="${paper}" stroke-width="1.45" opacity=".68"/></pattern>
  <pattern id="print" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 1h5" stroke="${paper}" stroke-width=".55" opacity=".55"/></pattern>
  <linearGradient id="edge"><stop stop-color="white" stop-opacity="0"/><stop offset=".19" stop-color="white"/><stop offset=".94" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity=".93"/></linearGradient>
  <mask id="cut"><rect width="640" height="204" fill="url(#edge)"/></mask>
</defs>
<g mask="url(#cut)">
  <circle cx="387" cy="88" r="60" fill="${ember}"/>
  <circle cx="387" cy="88" r="60" fill="url(#print)"/>
  ${path('M275 77l59-3 11-3 19 .5 4 2 27 1.5-48 2Zm46 7 41-2-12 2.8Zm74-30 30-1 11-4h17l5 2 27 2-18 2Zm-75 43 66-4-21 4Z',paper)}
  ${stroke('M138 98h66m-34-4h85m-29 4h61M491 63h82m-36-5h43M263 66h43m-68 4h31',mist,1)}
  ${stroke('M267 46q5-2 10 4 1-7 8-8m14-11q5-1 8 3 2-5 7-5m-22 29q4-1 7 3 1-4 6-5',ink,1.7)}
  ${ridge([[0,193],[92,157],[131,146],[185,117],[211,126],[247,102],[260,106],[283,89],[308,108],[317,105],[355,127],[375,114],[386,117],[417,92],[439,99],[466,84],[484,102],[515,86],[530,93],[553,76],[641,108]],mist,0,0,true)}
  ${path('M86 173 169 129 182 136 217 106 231 105 260 79 273 92 282 91 313 122 324 118 376 155 386 178Z',sage)}
  ${path('M114 159 169 129 172 134 141 156 176 136 182 136 218 106 231 105 260 79 253 97 243 100 229 118 227 113 197 138 207 121 161 155 176 147 169 154Z',paper)}
  ${path('m260 79 13 13 9-1 31 31-21-14-7-1-9-9-4 4-9-12-1 7-6-2Zm-72 68 43-32-9 12 33-26-37 41Zm74-46 5 2 16 22-14-12-2 4-8-12Z',paper)}
  ${path('M99 171 185 138 150 165 256 86 204 146 232 135 263 105 307 148 286 112 333 143 370 168Z','url(#etch)')}
  ${ridge([[0,202],[64,184],[115,174],[167,149],[212,138],[260,145],[290,141],[318,145],[355,135],[381,137],[420,116],[457,128],[507,122],[601,99],[641,112]],'#91a88b',11,3)}
  ${ridge([[4,207],[101,194],[142,170],[179,163],[215,167],[270,155],[302,160],[372,177],[460,149],[544,123],[645,127]],'#5e8069',18,4,true)}
  ${ridge([[29,212],[102,202],[127,195],[163,183],[195,181],[228,189],[262,192],[329,168],[388,153],[420,154],[458,147],[509,139],[577,164],[645,165]],fir,22,5)}
  <g fill="${ink}">
  ${tree(130,207,51,2)}${tree(152,210,78,1)}${tree(173,211,56,0)}${tree(197,216,39,1)}
  ${tree(373,186,52,1)}${tree(387,179,65,0)}${tree(401,179,39,2)}
  </g>
  <!-- Lookout, cable, inked beams, stair rail and pennant -->
  <g stroke="${ink}" stroke-linecap="round" stroke-linejoin="round" transform="translate(466 26)">
    <path d="M-22 49l-14 92M22 49l14 92M-12 49l-7 92M12 49l7 92" stroke-width="4"/>
    <path d="M-24 54 27 88h-54l57 39h-62l59-39-51-34h48l-51 34m-1 7 47 32m7-32-45 32" stroke-width="2.4"/>
    <path d="M-37 134 12 99h-27l35-31" stroke-width="4"/>
    <path d="M-37 127 12 92h-27l35-31M-34 124v6m9-12v7m9-13v6m9-12v7m8-12v6m9-12v6M-14 91v7m7-14v7m7-12v6m8-12v6m7-13v7" stroke-width="1.2"/>
    <path d="M-36 48h72v6h-72Z" fill="${ink}"/>
    <path d="M-33 47V35h66v12m-58-11v11m50-11v11M-36 40h71" stroke-width="2"/>
    <path d="M-21 20h42v28h-42Z" fill="${paper}" stroke-width="3"/>
    <path d="M-19 34h38v13h-38Z" fill="${ink}"/>
    <path d="M-15 22v10m8-10v10m8-10v10m8-10v10m8-10v10" stroke-width="2"/>
    <path d="M-20 38h32m-32 4H5" stroke="${paper}" stroke-width="1" opacity=".72"/>
    <path d="M-8 24h6v7h-6Z" fill="${ember}" stroke="none"/>
    <path d="M-29 20 0 7l29 13v2h-58Z" fill="${ink}" stroke-width="2"/>
    <path d="M-18 17 0 9l13 8Z" fill="${ember}" stroke="none"/>
    <path d="M0 8v-25" stroke-width="2"/>
    <path d="M1-17q6 3 18 0l-5 5 4 4Q8-6 1-9Z" fill="${ember}" stroke="none"/>
    <path d="M-18 12V-1m-4 3h8m42 54q19 39 77 45" stroke-width="1.3"/>
  </g>
  ${ridge([[0,214],[71,205],[143,199],[210,205],[289,196],[357,182],[422,160],[464,154],[501,158],[527,148],[556,147],[612,112],[646,127]],ink,13,5)}
  <g fill="${ink}">
  ${tree(519,177,66,0)}${tree(538,173,94,2)}${tree(557,163,80,1)}
  ${tree(582,170,148,0)}${tree(611,162,110,1)}${tree(631,178,163,2)}
  </g>
  ${path('M249 206q59-12 99-12l36-9-22-2 47-14-16 8 32-2-9 3 31-1 17 3-40-1-31 4 10 4-64 11 26 1-27 4Zm168-40 56-9-14 4 13 1-39 4 9-3Zm53 1 54-5-9 3 51-3-71 8-3-3Z',sage)}
  ${path('M325 204q72-14 95-17l34-1-27-3 54-2-30 3 16 3-39 3-12 4 70-1-101 5-15 6Zm184-18 80-22-25 12 62-14-93 28Z','url(#etch)')}
  ${stroke('M103 203h34m52-4h23m7 4h32m15-2h34m-12-4h40m-1 4h20m17-11h23m-60 2h37m40-17h12',paper,1.2)}
</g>
</svg>`;
const output = new URL('../public/radar.svg', import.meta.url);
if (process.argv.includes('--check')) {
  if (await readFile(output, 'utf8') !== drawing + '\n') {
    throw new Error('Masthead is out of date. Run node scripts/illustration.mjs to regenerate it.');
  }
  console.log('PASS · checked-in masthead matches its source');
} else {
  await writeFile(output, drawing + '\n');
}
