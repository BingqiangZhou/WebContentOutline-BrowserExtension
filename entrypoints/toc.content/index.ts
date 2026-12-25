import tocCss from './style.css?inline';
import { startTocContent } from '../../src/content.js';
import { setTocCssText } from '../../src/ui/shadow-root.js';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  registration: 'runtime',
  runAt: 'document_idle',
  main(ctx) {
    setTocCssText(tocCss);
    startTocContent(ctx);
  },
});
