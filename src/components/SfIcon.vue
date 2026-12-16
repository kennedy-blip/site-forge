<script setup>
/**
 * SfIcon — inline SVG icon set (24×24 stroke icons, no icon fonts, no CDN).
 * Usage: <SfIcon name="plus" :size="16" />
 */
import { computed } from 'vue';

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 16 },
  strokeWidth: { type: [Number, String], default: 1.8 },
});

/**
 * Each entry is an array of <path> `d` strings, except `{ circle: [cx,cy,r] }`
 * or `{ rect: [x,y,w,h,rx] }` shapes.
 */
const ICONS = {
  // --- navigation / shell
  blocks: ['M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  pages: ['M6 3h9l5 5v13H6z', 'M15 3v5h5', 'M9 13h8M9 17h8M9 9h3'],
  cms: ['M4 5h16v4H4zM4 11h16v4H4zM4 17h16v2H4z'],
  components: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z', 'M12 12l8-4.5M12 12v9M12 12L4 7.5'],
  assets: ['M4 5h16v14H4z', 'M8.5 10.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z', 'M5 17l5-5 3 3 2.5-2.5L19 16'],
  doctor: ['M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z', 'M9 12h6M12 9v6'],
  a11y: ['M12 5a2 2 0 100 4 2 2 0 100-4z', 'M5 9h14', 'M12 9v5M9 21l3-7 3 7'],
  breakpoints: ['M3 5h18v11H3z', 'M8 20h8M12 16v4', 'M8 9h2v3H8zM14 9h2v3h-2z'],
  routes: ['M6 20V9a4 4 0 014-4h8', 'M15 3l3 2.5L15 8', 'M18 20V11a4 4 0 00-4-4H6'],
  export: ['M12 3v12', 'M8 11l4 4 4-4', 'M4 17v3h16v-3'],
  apk: ['M7 8h10v11H7z', 'M9 8V6a3 3 0 016 0v2', 'M10 12h.01M14 12h.01', 'M4 4l1.5 1.5M20 4l-1.5 1.5'],
  settings: ['M12 9a3 3 0 100 6 3 3 0 100-6z', 'M19 12l1.5-1.2-1-2.4-1.9.4-1.4-1.4.4-1.9-2.4-1L13 5.9h-2L9.8 4.5l-2.4 1 .4 1.9L6.4 8.8 4.5 8.4l-1 2.4L5 12l-1.5 1.2 1 2.4 1.9-.4 1.4 1.4-.4 1.9 2.4 1L11 18.1h2l1.2 1.4 2.4-1-.4-1.9 1.4-1.4 1.9.4 1-2.4z'],
  shortcuts: ['M3 6h18v12H3z', 'M7 10h.01M11 10h.01M15 10h.01M7 14h10'],
  undo: ['M9 7L4 12l5 5', 'M4 12h10a5 5 0 010 10h-3'],
  redo: ['M15 7l5 5-5 5', 'M20 12H10a5 5 0 000 10h3'],
  search: ['M11 4a7 7 0 100 14 7 7 0 100-14z', 'M20 20l-4-4'],
  plus: ['M12 5v14M5 12h14'],
  minus: ['M5 12h14'],
  close: ['M6 6l12 12M18 6L6 18'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  chevronRight: ['M9 5l7 7-7 7'],
  chevronDown: ['M5 9l7 7 7-7'],
  chevronLeft: ['M15 5l-7 7 7 7'],
  arrowUp: ['M12 19V5M6 11l6-6 6 6'],
  arrowDown: ['M12 5v14M6 13l6 6 6-6'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v6M14 11v6'],
  copy: ['M8 8h11v12H8z', 'M5 16V4h11'],
  edit: ['M4 20h4l11-11-4-4L4 16z', 'M13.5 6.5l4 4'],
  eye: ['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z', 'M12 9a3 3 0 100 6 3 3 0 100-6z'],
  save: ['M5 4h11l3 3v13H5z', 'M8 4v5h7V4M8 14h8v6H8z'],
  device: ['M7 3h10a1 1 0 011 1v16a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1z', 'M10 19h4'],
  desktop: ['M3 5h18v11H3z', 'M8 20h8M12 16v4'],
  tablet: ['M6 3h12a1 1 0 011 1v16a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z', 'M11 19h2'],
  mobile: ['M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1z', 'M11 18h2'],
  refresh: ['M20 12a8 8 0 11-2.3-5.7', 'M20 4v5h-5'],
  warning: ['M12 3l10 18H2z', 'M12 10v5M12 18h.01'],
  info: ['M12 3a9 9 0 100 18 9 9 0 100-18z', 'M12 11v6M12 8h.01'],
  error: ['M12 3a9 9 0 100 18 9 9 0 100-18z', 'M9 9l6 6M15 9l-6 6'],
  lock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 016 0v3'],
  unlock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 015.5-1.7'],
  theme: ['M12 3a9 9 0 100 18 9 9 0 100-18z', 'M12 3v18', 'M12 7h5M12 11h7M12 15h5'],
  link: ['M9 15l6-6', 'M8 12l-2 2a3 3 0 104 4l2-2', 'M16 12l2-2a3 3 0 10-4-4l-2 2'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5'],
  image: ['M4 5h16v14H4z', 'M8.5 10.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z', 'M5 17l5-5 3 3 2.5-2.5L19 16'],
  heading: ['M5 5v14M13 5v14M5 12h8M16 19h4M18 5v14'],
  paragraph: ['M4 6h16M4 10.5h16M4 15h12M4 19.5h8'],
  richText: ['M5 5h14v3H5zM5 11h14M5 14h14M5 17h9'],
  button: ['M4 8h16v8H4z', 'M8 12h8'],
  quote: ['M6 17c-2 0-3-1.5-3-3.5C3 10 5 7 8 6l1 2c-1.5.8-2.3 1.8-2.5 3H8v6H6z', 'M15 17c-2 0-3-1.5-3-3.5 0-3.5 2-6.5 5-7.5l1 2c-1.5.8-2.3 1.8-2.5 3H17v6h-2z'],
  divider: ['M3 12h18'],
  spacer: ['M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4'],
  navigation: ['M4 6h16M4 12h10M4 18h7M17 12l3 3-3 3'],
  footer: ['M4 5h16v4H4zM4 13h6M4 17h6M13 13h7M13 17h7'],
  collectionList: ['M4 5h16v3H4zM4 10.5h16v3H4zM4 16h16v3H4z'],
  section: ['M3 5h18v6H3zM3 13h18v6H3z'],
  container: ['M4 4h16v16H4zM8 8h8v8H8z'],
  stack: ['M5 4h14v3H5zM5 10.5h14v3H5zM5 17h14v3H5z'],
  grid: ['M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  dot: ['M12 10a2 2 0 100 4 2 2 0 100-4z'],
  grip: ['M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01'],
  history: ['M4 12a8 8 0 108-8 8 8 0 00-6.9 4', 'M4 5v4h4', 'M12 8v4l3 2'],
  monitor: ['M3 4h18v12H3z', 'M8 20h8M12 16v4'],
  sparkles: ['M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8z', 'M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5', 'M3 17.5l9 5 9-5'],
  globe: ['M12 3a9 9 0 100 18 9 9 0 100-18z', 'M3 12h18', 'M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z'],
  tag: ['M4 4h8l8 8-8 8-8-8z', 'M8.5 8.5h.01'],
  package: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z', 'M12 12l8-4.5M12 12v9M12 12L4 7.5'],
  rocket: ['M5 15c-1 2-1 4-1 4s2 0 4-1', 'M14 4c3 0 6 3 6 6-1.5 3-5 6-9 8l-4-4c2-4 5-8.5 7-10z', 'M9 15l-3-3', 'M15 9h.01'],
  shield: ['M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z'],
  clock: ['M12 3a9 9 0 100 18 9 9 0 100-18z', 'M12 7v5l3.5 2'],
  download: ['M12 3v12', 'M8 11l4 4 4-4', 'M4 19h16'],
  upload: ['M12 15V3', 'M8 7l4-4 4 4', 'M4 19h16'],
  wand: ['M4 20l10-10', 'M14 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1z', 'M19 11l.6 1.4L21 13l-1.4.6L19 15l-.6-1.4L17 13l1.4-.6z'],
  cpu: ['M6 6h12v12H6z', 'M9 9h6v6H9z', 'M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3'],
  qr: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z', 'M14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z'],
  file: ['M6 3h9l5 5v13H6z', 'M15 3v5h5'],
  folder: ['M3 6h7l2 2h9v11H3z'],
  componentInstance: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z', 'M12 12l8-4.5M12 12v9M12 12L4 7.5'],
  collectionTemplate: ['M4 5h16v4H4zM4 11h16v4H4zM4 17h16v2H4z'],
  static: ['M6 3h9l5 5v13H6z', 'M15 3v5h5', 'M9 13h8M9 17h8M9 9h3'],
  // --- terminal / shell aliases
  'chevron-up': ['M5 15l7-7 7 7'],
  'chevron-down': ['M5 9l7 7 7-7'],
  'arrow-up': ['M12 19V5M6 11l6-6 6 6'],
  'arrow-down': ['M12 5v14M6 13l6 6 6-6'],
  'arrow-left': ['M19 12H5M11 6l-6 6 6 6'],
  'arrow-right': ['M5 12h14M13 6l6 6-6 6'],
  chevronUp: ['M5 15l7-7 7 7'],
  chevronRight: ['M9 5l7 7-7 7'],
  arrowLeft: ['M19 12H5M11 6l-6 6 6 6'],
  arrowRight: ['M5 12h14M13 6l6 6-6 6'],
};

const shapes = computed(() => {
  const def = ICONS[props.name];
  if (def) return def;
  return ICONS.dot;
});
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    class="sf-icon"
  >
    <path v-for="(d, i) in shapes" :key="i" :d="d" />
  </svg>
</template>

<style scoped>
.sf-icon {
  display: inline-block;
  flex: 0 0 auto;
  vertical-align: middle;
}
</style>
