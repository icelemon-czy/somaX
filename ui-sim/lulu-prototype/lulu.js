// Soma · 水豚Soma UI prototype — original SVG illustration inspired by the capybara look
const C = {
  latte: '#9A8470', tang: '#F39237', border: '#EADFCC',
  fur: '#E9B56A', furDark: '#C98F47', outline: '#8A5A33',
  muzzle: '#F7DDAA', muzzleLine: '#C9995C', ear: '#B9824A', earIn: '#8E5E33',
  cheek: '#F4A08C', shortsDark: '#D26F1C', paw: '#B9824A',
};
function lulu(state, uid) {
  const sw = 3.2;
  const eyes = {
    idle: `<path d="M78 118 Q92 106 106 118" /><path d="M154 118 Q168 106 182 118" />`,
    listening: `<ellipse cx="92" cy="116" rx="10" ry="12" fill="#3A281C" stroke="none"/>
      <ellipse cx="168" cy="116" rx="10" ry="12" fill="#3A281C" stroke="none"/>
      <circle cx="95.5" cy="111.5" r="3.8" fill="#fff" stroke="none"/>
      <circle cx="171.5" cy="111.5" r="3.8" fill="#fff" stroke="none"/>`,
    thinking: `<path d="M80 116 Q92 108 104 114" /><path d="M156 114 Q168 108 180 116" />
      <circle cx="93" cy="121" r="3.2" fill="#3A281C" stroke="none"/><circle cx="167" cy="121" r="3.2" fill="#3A281C" stroke="none"/>`,
    speaking: `<path d="M79 119 Q92 104 105 119" /><path d="M155 119 Q168 104 181 119" />`,
  }[state];
  const mouth = {
    idle: `<path d="M121 160 Q125.5 165 130 160 Q134.5 165 139 160"/>`,
    listening: `<ellipse cx="130" cy="162" rx="4.5" ry="5.5" fill="#6B3E2A" stroke="#6B3E2A"/>`,
    thinking: `<path d="M123 162 Q127 158.5 131 162 Q135 165.5 138 161"/>`,
    speaking: `<path d="M117 157 Q130 154 143 157 Q141 173 130 173.5 Q119 173 117 157 Z" fill="#7A4030"/>
      <path d="M122.5 168 Q130 164 137.5 168 Q135 173 130 173.3 Q125 173 122.5 168 Z" fill="#EE8E86" stroke="none"/>
      <rect x="124" y="156.6" width="12" height="4.2" rx="1.6" fill="#FFFDF6" stroke="none"/>`,
  }[state];
  const brows = state === 'listening'
    ? `<path d="M80 98 Q92 92 104 97" stroke="${C.furDark}" stroke-width="2.6"/><path d="M156 97 Q168 92 180 98" stroke="${C.furDark}" stroke-width="2.6"/>`
    : state === 'thinking'
    ? `<path d="M80 101 Q92 98 104 100" stroke="${C.furDark}" stroke-width="2.4"/><path d="M156 94 Q168 90 180 95" stroke="${C.furDark}" stroke-width="2.4"/>`
    : '';
  const ears = state === 'listening'
    ? `<ellipse cx="58" cy="74" rx="13" ry="11" transform="rotate(-30 58 74)"/>
       <ellipse cx="59" cy="75" rx="7" ry="5.5" transform="rotate(-30 59 75)" fill="${C.earIn}" stroke="none"/>
       <ellipse cx="202" cy="74" rx="13" ry="11" transform="rotate(30 202 74)"/>
       <ellipse cx="201" cy="75" rx="7" ry="5.5" transform="rotate(30 201 75)" fill="${C.earIn}" stroke="none"/>`
    : `<ellipse cx="52" cy="90" rx="13" ry="10" transform="rotate(-18 52 90)"/>
       <ellipse cx="53" cy="91" rx="7" ry="5" transform="rotate(-18 53 91)" fill="${C.earIn}" stroke="none"/>
       <ellipse cx="208" cy="90" rx="13" ry="10" transform="rotate(18 208 90)"/>
       <ellipse cx="207" cy="91" rx="7" ry="5" transform="rotate(18 207 91)" fill="${C.earIn}" stroke="none"/>`;
  const arms = state === 'speaking'
    ? `<path d="M70 186 Q48 176 50 160 Q60 158 66 170 Q70 178 80 182 Z" fill="${C.fur}" />
       <ellipse cx="190" cy="196" rx="15" ry="12" transform="rotate(20 190 196)" fill="${C.fur}"/>`
    : state === 'thinking'
    ? `<ellipse cx="72" cy="198" rx="15" ry="12" transform="rotate(-20 72 198)" fill="${C.fur}"/>
       <path d="M186 194 Q206 190 200 176 Q190 172 184 180 Z" fill="${C.fur}"/>
       <circle cx="198" cy="172" r="9" fill="${C.fur}" stroke="${C.outline}" stroke-width="${sw}"/>`
    : `<ellipse cx="70" cy="198" rx="15" ry="12" transform="rotate(-20 70 198)" fill="${C.fur}"/>
       <ellipse cx="190" cy="198" rx="15" ry="12" transform="rotate(20 190 198)" fill="${C.fur}"/>`;
  const tilt = state === 'thinking' ? 'rotate(-5 130 150)' : '';
  const extras = {
    idle: `<text x="212" y="46" font-family="Nunito, sans-serif" font-weight="800" font-size="20" fill="${C.latte}" opacity=".7">z</text>
           <text x="228" y="28" font-family="Nunito, sans-serif" font-weight="800" font-size="14" fill="${C.latte}" opacity=".5">z</text>`,
    listening: `<g fill="none" stroke="${C.tang}" stroke-width="3.2" stroke-linecap="round" opacity=".9">
        <path d="M34 110 Q26 128 34 146"/><path d="M22 100 Q10 128 22 156" opacity=".55"/>
        <path d="M226 110 Q234 128 226 146"/><path d="M238 100 Q250 128 238 156" opacity=".55"/></g>`,
    thinking: `<g><circle cx="214" cy="96" r="4" fill="#FFFDF8" stroke="${C.border}" stroke-width="2"/>
        <circle cx="226" cy="80" r="6.5" fill="#FFFDF8" stroke="${C.border}" stroke-width="2"/>
        <circle cx="236" cy="58" r="10" fill="#FFFDF8" stroke="${C.border}" stroke-width="2"/>
        <circle cx="236" cy="58" r="3.5" fill="${C.tang}" stroke="none"/></g>`,
    speaking: `<g fill="${C.tang}" opacity=".85">
        <path d="M226 92 l2.6 6.4 6.4 2.6 -6.4 2.6 -2.6 6.4 -2.6 -6.4 -6.4 -2.6 6.4 -2.6z"/>
        <path d="M34 150 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" opacity=".7"/></g>
      <g fill="none" stroke="${C.tang}" stroke-width="3" stroke-linecap="round" opacity=".7"><path d="M222 124 Q230 136 222 148"/></g>`,
  }[state];
  const tangRot = state === 'thinking' ? 'rotate(14 132 50)' : state === 'speaking' ? 'rotate(-8 132 50)' : '';
  return `<svg viewBox="0 0 260 250" width="260" height="250" xmlns="http://www.w3.org/2000/svg" class="lulu lulu-${state}">
  <defs>
    <radialGradient id="fur${uid}" cx="42%" cy="30%" r="75%">
      <stop offset="0" stop-color="#F6D296"/><stop offset=".55" stop-color="${C.fur}"/><stop offset="1" stop-color="#DBA258"/>
    </radialGradient>
    <radialGradient id="tang${uid}" cx="38%" cy="32%" r="70%">
      <stop offset="0" stop-color="#FFC46B"/><stop offset=".6" stop-color="#F79A3A"/><stop offset="1" stop-color="#E27A1E"/>
    </radialGradient>
    <linearGradient id="shorts${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F79A3C"/><stop offset="1" stop-color="#E67B22"/>
    </linearGradient>
  </defs>
  <ellipse cx="130" cy="236" rx="78" ry="8" fill="#C9A77A" opacity=".28"/>
  ${extras}
  <g transform="${tilt}" stroke="${C.outline}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">
    <path d="M62 176 C62 150 90 142 130 142 C170 142 198 150 198 176 L198 206 C198 226 176 232 130 232 C84 232 62 226 62 206 Z" fill="url(#fur${uid})"/>
    <path d="M63 190 C84 197 176 197 197 190 L197 210 C197 226 176 232 130 232 C84 232 63 226 63 210 Z" fill="url(#shorts${uid})"/>
    <path d="M63 190 C84 197 176 197 197 190" fill="none" stroke="${C.shortsDark}" stroke-width="2.4"/>
    <path d="M130 214 L130 230" stroke="${C.shortsDark}" stroke-width="2.2"/>
    <ellipse cx="98" cy="230" rx="17" ry="8" fill="${C.paw}"/>
    <ellipse cx="162" cy="230" rx="17" ry="8" fill="${C.paw}"/>
    <path d="M93 228 v5 M98 227 v6 M103 228 v5" stroke="${C.earIn}" stroke-width="1.6"/>
    <path d="M157 228 v5 M162 227 v6 M167 228 v5" stroke="${C.earIn}" stroke-width="1.6"/>
    ${arms}
    <g fill="${C.ear}">${ears}</g>
    <path d="M130 56 C176 56 210 70 212 108 C214 140 204 160 184 170 C166 179 94 179 76 170 C56 160 46 140 48 108 C50 70 84 56 130 56 Z" fill="url(#fur${uid})"/>
    <path d="M92 76 Q112 66 136 68" fill="none" stroke="#FBE3B6" stroke-width="6" opacity=".7"/>
    <path d="M130 124 C156 124 178 132 178 150 C178 166 160 174 130 174 C100 174 82 166 82 150 C82 132 104 124 130 124 Z" fill="${C.muzzle}" stroke="${C.muzzleLine}" stroke-width="2.4"/>
    <ellipse cx="119" cy="141" rx="3.6" ry="2.8" transform="rotate(-20 119 141)" fill="#7A4E2C" stroke="none"/>
    <ellipse cx="141" cy="141" rx="3.6" ry="2.8" transform="rotate(20 141 141)" fill="#7A4E2C" stroke="none"/>
    <ellipse cx="76" cy="146" rx="12" ry="7" fill="${C.cheek}" opacity=".72" stroke="none"/>
    <ellipse cx="184" cy="146" rx="12" ry="7" fill="${C.cheek}" opacity=".72" stroke="none"/>
    <g fill="none" stroke="${C.outline}" stroke-width="3.4">${eyes}</g>
    ${brows}
    <g fill="none" stroke="#6B3E2A" stroke-width="2.8">${mouth}</g>
    <g transform="${tangRot}">
      <path d="M131 44 Q130 36 134 32" fill="none" stroke="#7A5230" stroke-width="3"/>
      <path d="M134 34 C142 22 158 22 164 28 C156 38 144 40 134 34 Z" fill="#7DB36A" stroke="#4F7F45" stroke-width="2"/>
      <path d="M136 34 Q148 30 160 28" fill="none" stroke="#5E914F" stroke-width="1.4"/>
      <ellipse cx="131" cy="50" rx="21" ry="17" fill="url(#tang${uid})" stroke="#C96A1C" stroke-width="2.4"/>
      <ellipse cx="123" cy="43" rx="6" ry="3.5" transform="rotate(-25 123 43)" fill="#FFE0A8" opacity=".75" stroke="none"/>
      <circle cx="131" cy="35.5" r="1.8" fill="#C96A1C" stroke="none"/>
    </g>
  </g>
</svg>`;
}