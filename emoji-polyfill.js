(function () {
    /*
     * Configuration:
     * To use custom font URLs, define a global variable EMOJI_POLYFILL_FONT_URLS before loading this script.
     * Example definition:
     * window.EMOJI_POLYFILL_FONT_URLS = [
     * 'https://example.com/font1.otf',
     * 'https://example.com/font2.ttf'
     * ];
     */
    const FONT_URLS = window.EMOJI_POLYFILL_FONT_URLS || [
        'https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io/fonts/NotoSansSymbols/unhinted/otf/NotoSansSymbols-Regular.otf',
        'https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io/fonts/NotoSansSymbols2/unhinted/otf/NotoSansSymbols2-Regular.otf',
        'https://cdn.jsdelivr.net/gh/hfg-gmuend/openmoji/font/OpenMoji-color-glyf_colr_0/OpenMoji-color-glyf_colr_0.ttf'
    ];

    const CACHE_KEY = 'emoji_vector_cache';
    const SYMBOL_REGEX = /[\p{Extended_Pictographic}\u{1F300}-\u{1F5FF}]/gu;

    let cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    let isCacheUpdated = false;
    let opentype = null;

    // Caches the Promises of font loading/parsing to prevent redundant network requests 
    // during concurrent getSvgFromFont executions.
    const fontPromises = new Map();

    // Flag to prevent the MutationObserver from triggering an infinite loop during DOM modifications.
    let isMutatingDOM = false;

    // Injects CSS styles required for visually hiding original emojis while keeping them selectable for clipboard operations.
    function injectStyles() {
        if (document.getElementById('emoji-polyfill-styles')) return;
        const style = document.createElement('style');
        style.id = 'emoji-polyfill-styles';
        style.textContent = `
      .emoji-polyfill-wrap {
        display: inline-flex;
        align-items: center;
        position: relative;
        vertical-align: baseline;
      }
      .emoji-polyfill-original {
        position: absolute;
        opacity: 0;
        pointer-events: none;
        width: 1px;
        height: 1px;
        overflow: hidden;
        /* Keeps the original text selectable for clipboard operations */
      }
      .emoji-polyfill-svg {
        user-select: none;
        -webkit-user-select: none;
        pointer-events: none;
        display: inline-block;
      }
    `;
        document.head.appendChild(style);
    }

    // Initializes a hidden Canvas element to detect native browser support for specific emojis.
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.textBaseline = 'top';
    ctx.font = '16px Arial, sans-serif';

    // Generates reference pixel data for the "tofu" (missing character) glyph.
    ctx.fillText('\uFFFF', 0, 0);
    const tofuData = ctx.getImageData(0, 0, 20, 20).data;

    // Evaluates pixel data to determine if the browser successfully renders the character.
    function checkCanvasRender(char) {
        ctx.clearRect(0, 0, 20, 20);
        ctx.fillText(char, 0, 0);
        const charData = ctx.getImageData(0, 0, 20, 20).data;
        let hasPixels = false;
        let isTofu = true;

        for (let i = 0; i < charData.length; i += 4) {
            if (charData[i + 3] > 0) hasPixels = true;
            if (charData[i] !== tofuData[i] || charData[i + 1] !== tofuData[i + 1] ||
                charData[i + 2] !== tofuData[i + 2] || charData[i + 3] !== tofuData[i + 3]) {
                isTofu = false;
            }
        }
        return hasPixels && !isTofu;
    }

    // Extracts SVG path data for a specific character by sequentially checking the configured fonts.
    async function getSvgFromFont(char) {
        if (!opentype) {
            try {
                const module = await import('https://cdn.jsdelivr.net/npm/opentype.js@latest/dist/opentype.module.min.js');
                opentype = module.default || module;
            } catch (err) {
                console.error('[EmojiPolyfill] Failed to load opentype.js:', err);
                return 'non-vector';
            }
        }

        for (const fontUrl of FONT_URLS) {
            // Initiate font fetch and parse only if it hasn't been requested yet.
            if (!fontPromises.has(fontUrl)) {
                const fontPromise = fetch(fontUrl)
                    .then(res => res.arrayBuffer())
                    .then(buffer => opentype.parse(buffer))
                    .catch(err => {
                        console.warn(`[EmojiPolyfill] Failed to load font ${fontUrl}:`, err);
                        return null; // Return null to allow fallback to the next font
                    });
                fontPromises.set(fontUrl, fontPromise);
            }

            const font = await fontPromises.get(fontUrl);
            if (!font) continue; // Skips to the next font if parsing or fetching failed.

            const glyph = font.charToGlyph(char);

            // Verifies glyph existence. opentype.js returns "notdef" (index 0) or undefined unicode for missing glyphs.
            if (glyph && glyph.unicode !== undefined && glyph.index !== 0) {
                const fontSize = font.unitsPerEm;
                const path = glyph.getPath(0, font.ascender, fontSize);
                const pathData = path.toSVG().match(/d="([^"]+)"/);

                if (pathData) {
                    const advanceWidth = glyph.advanceWidth || fontSize;
                    const emHeight = font.ascender - font.descender;
                    const svgWidth = advanceWidth / fontSize;
                    const svgHeight = emHeight / fontSize;
                    const vAlign = font.descender / fontSize;

                    return `<svg class="emoji-polyfill-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${advanceWidth} ${emHeight}" preserveAspectRatio="xMinYMin meet" style="width:${svgWidth}em; height:${svgHeight}em; margin-bottom:${vAlign}em;"><path d="${pathData[1]}" fill="currentColor"/></svg>`;
                }
            }
        }

        // Returns a fallback identifier if no font contains a valid vector glyph for the character.
        return 'non-vector';
    }

    // Processes an array of DOM nodes to identify and replace unsupported emojis.
    async function processNodes(rootNodes) {
        const textNodes = [];
        const uniqueSymbols = new Set();

        // Recursively collects all text nodes containing target pictographic characters.
        for (const root of rootNodes) {
            if (root.nodeType === Node.TEXT_NODE) {
                const parentTag = root.parentElement ? root.parentElement.tagName : '';
                if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(parentTag)) continue;
                if (root.nodeValue.match(SYMBOL_REGEX)) {
                    textNodes.push(root);
                }
            } else if (root.nodeType === Node.ELEMENT_NODE) {
                // Skips container elements that have already been processed and wrapped.
                if (root.classList && root.classList.contains('emoji-polyfill-wrap')) continue;

                const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
                while (walker.nextNode()) {
                    const node = walker.currentNode;
                    const parent = node.parentElement;
                    if (parent && (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(parent.tagName) || parent.classList.contains('emoji-polyfill-wrap') || parent.classList.contains('emoji-polyfill-original'))) {
                        continue;
                    }
                    if (node.nodeValue.match(SYMBOL_REGEX)) {
                        textNodes.push(node);
                    }
                }
            }
        }

        if (textNodes.length === 0) return;

        // Extracts a unique set of emojis from the collected text nodes for batch processing.
        textNodes.forEach(node => {
            const matches = node.nodeValue.match(SYMBOL_REGEX);
            if (matches) matches.forEach(char => uniqueSymbols.add(char));
        });

        // Verifies native rendering capabilities and generates SVG data for un-cached emojis.
        for (const char of uniqueSymbols) {
            if (cache[char]) continue;

            if (checkCanvasRender(char)) {
                cache[char] = 'Correct';
            } else {
                cache[char] = await getSvgFromFont(char);
            }
            isCacheUpdated = true;
        }

        if (isCacheUpdated) {
            localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
            isCacheUpdated = false;
        }

        // Temporarily disables the MutationObserver to prevent infinite loops during DOM manipulation.
        isMutatingDOM = true;

        // Replaces un-renderable emojis within text nodes with their corresponding SVG polyfills.
        for (const node of textNodes) {
            if (!node.parentNode) continue;

            let text = node.nodeValue;
            let needsReplacement = false;

            for (const char of uniqueSymbols) {
                if (cache[char] && cache[char].startsWith('<svg') && text.includes(char)) {
                    needsReplacement = true;
                    break;
                }
            }

            if (needsReplacement) {
                const fragment = document.createDocumentFragment();
                let currentIndex = 0;

                text.replace(SYMBOL_REGEX, (match, offset) => {
                    if (cache[match] && cache[match].startsWith('<svg')) {
                        if (offset > currentIndex) {
                            fragment.appendChild(document.createTextNode(text.slice(currentIndex, offset)));
                        }
                        // Wraps the original character and SVG in a container to maintain clipboard integrity.
                        const span = document.createElement('span');
                        span.className = 'emoji-polyfill-wrap';
                        span.innerHTML = `
              <span class="emoji-polyfill-original">${match}</span>
              ${cache[match]}
            `;
                        fragment.appendChild(span);
                        currentIndex = offset + match.length;
                    }
                    return match;
                });

                if (currentIndex < text.length) {
                    fragment.appendChild(document.createTextNode(text.slice(currentIndex)));
                }
                node.parentNode.replaceChild(fragment, node);
            }
        }

        // Re-enables the MutationObserver in the next event loop tick after DOM updates are complete.
        setTimeout(() => { isMutatingDOM = false; }, 0);
    }

    // Initializes the polyfill script by injecting dependencies and processing the initial DOM.
    function init() {
        injectStyles();

        // Performs an initial scan of the entire document body.
        processNodes([document.body]);

        // Sets up a MutationObserver to handle dynamically appended text or elements.
        const observer = new MutationObserver((mutations) => {
            if (isMutatingDOM) return;

            const nodesToProcess = [];
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    mutation.addedNodes.forEach(node => nodesToProcess.push(node));
                } else if (mutation.type === 'characterData') {
                    nodesToProcess.push(mutation.target);
                }
            }

            if (nodesToProcess.length > 0) {
                processNodes(nodesToProcess);
            }
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }

    // Executes initialization immediately if the DOM is ready, otherwise waits for the DOMContentLoaded event.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Exposes a global function to allow manual triggering of the polyfill process for asynchronous frameworks.
    window.forceEmojiPolyfill = () => processNodes([document.body]);
})();