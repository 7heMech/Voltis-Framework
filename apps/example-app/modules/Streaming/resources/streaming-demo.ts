import { StreamingDemoPage } from './StreamingDemoPage';

// The streaming demo page's front-end entry, which StreamingDemoView loads
// with assets(). It runs as a module script, after the page has been
// parsed, so every panel is in place.
new StreamingDemoPage(document).start();
