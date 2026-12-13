import { renderStrokeToSvg } from './sketch.js';
import { resolveThemeColorToken } from './theme-colors.js';

/**
 * Caveman Notes - Editor Module
 * Handles Markdown rendering and Image injection
 */
export class Editor {
  constructor(vault) {
    this.vault = vault;
  }

  async processMarkdown(content) {
    if (!content || content.trim() === '') {
      return `<div style="opacity: 0.5; font-style: italic; padding: 20px; text-align: center; line-height: 1.8;">
        press 'edit' to start editing your markdown file<br>
        <div style="margin-top: 20px; font-size: 0.9em; opacity: 0.7; max-width: 400px; margin-left: auto; margin-right: auto; text-align: left; border-top: 1px dashed var(--text-primary); padding-top: 15px;">
           • folder field is a <b>path</b> (e.g. <i>work/notes/2026</i>)<br>
           • connect notes with <b>[[note title]]</b><br>
           • use <b>![video]</b> for mp4/webm/YouTube<br>
           • resize: <b>![image 500 300](link)</b> or <b>![[img 300 300]]</b><br>
           • sketch: <b>[sketch 300 300]</b> vector ink with color wheel<br>
           • check <b>canvas</b> mode for visual thinking
        </div>
      </div>`;
    }
    let md = content;
    
    // Caveman normalization: convert common bullet points (•) to markdown asterisks (*)
    // so marked can parse them as proper list items for the task list logic.
    md = md.replace(/^[ \t]*•/gm, (match) => match.replace('•', '*'));

    // Replace Obsidian-style [[img-id]] with placeholders for lazy loading, adding support for sizing and alignment: ![[id width height]] or ![[id scale% align]]
    const parseImageParams = (tokensStr) => {
      if (!tokensStr) return { width: null, height: null, scale: null, align: null, altText: '' };
      
      const tokens = tokensStr.trim().split(/\s+/);
      let width = null;
      let height = null;
      let scale = null;
      let align = null;
      let remainingTokens = [];

      for (const token of tokens) {
        const tLower = token.toLowerCase();
        
        if (['r', 'c', 'l', 'right', 'center', 'left'].includes(tLower)) {
          if (tLower === 'r' || tLower === 'right') align = 'right';
          else if (tLower === 'c' || tLower === 'center') align = 'center';
          else if (tLower === 'l' || tLower === 'left') align = 'left';
        } else if (/^\d+%$/.test(token)) {
          scale = token;
        } else if (/^\d+$/.test(token)) {
          if (width === null) {
            width = token + 'px';
          } else if (height === null) {
            height = token + 'px';
          }
        } else {
          remainingTokens.push(token);
        }
      }

      return { width, height, scale, align, altText: remainingTokens.join(' ') };
    };

    const renderImageHtml = ({ id, url, alt, width, height, scale, align, isVaultImg }) => {
      let imgStyle = `max-width: 100%; vertical-align: top; margin: 10px 5px; object-fit: contain;`;
      if (scale) {
        imgStyle += ` width: ${scale}; height: auto;`;
      } else if (width && height) {
        const wNum = parseInt(width, 10);
        const hNum = parseInt(height, 10);
        imgStyle += ` width: ${width}; max-width: 100%; height: auto; aspect-ratio: ${wNum} / ${hNum};`;
      } else {
        imgStyle += ` width: ${width || 'auto'}; height: ${height || 'auto'};`;
      }

      if (align) {
        imgStyle += ` display: block; margin: 0;`;
        let justify = 'flex-start';
        if (align === 'center') justify = 'center';
        else if (align === 'right') justify = 'flex-end';
        
        const containerStyle = `display: flex; justify-content: ${justify}; width: 100%; margin: 10px 0; clear: both;`;
        
        if (isVaultImg) {
          return `<div style="${containerStyle}"><img data-img-id="${id}" class="lazy-vault-img" loading="lazy" style="${imgStyle}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E"></div>`;
        } else {
          return `<div style="${containerStyle}"><img src="${url}" alt="${alt}" style="${imgStyle}" loading="eager" decoding="sync" referrerpolicy="no-referrer"></div>`;
        }
      } else {
        if (isVaultImg) {
          return `<span><img data-img-id="${id}" class="lazy-vault-img" loading="lazy" style="${imgStyle}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E"></span>`;
        } else {
          return `<span><img src="${url}" alt="${alt}" style="${imgStyle}" loading="eager" decoding="sync" referrerpolicy="no-referrer"></span>`;
        }
      }
    };

    md = md.replace(/!\[\[(img-[a-zA-Z0-9_-]*)(?:\s+([^\]]+))?\]\]/g, (match, id, paramStr) => {
      const params = parseImageParams(paramStr);
      return renderImageHtml({
        id,
        isVaultImg: true,
        ...params
      });
    });

    // Video & YouTube support: ![video](link) or ![video 500 300](link)
    md = md.replace(/!\[video(?:\s+(\d+))?(?:\s+(\d+))?\]\((.*?)\)/g, (match, w, h, url) => {
      const u = url.trim();
      const width = w ? `${w}px` : 'auto';
      const height = h ? `${h}px` : 'auto';
      const style = `max-width:100%; width: ${width}; height: ${height}; margin: 10px 5px; border: 1px solid var(--text-primary); vertical-align: top;`;
      
      // YouTube Detector
      const ytMatch = u.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/);
      if (ytMatch) {
         return `<span><iframe src="https://www.youtube.com/embed/${ytMatch[1]}" 
          style="${style} aspect-ratio: 16/9;" 
          frameborder="0" 
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" 
          allowfullscreen></iframe></span>`;
      }

      const type = u.endsWith('.webm') ? 'video/webm' : 'video/mp4';
      return `<span><video controls loop muted playsinline crossorigin="anonymous" referrerpolicy="no-referrer" style="${style}">
  <source src="${u}" type="${type}">
  Your browser does not support the video tag.
</video></span>`;
    });

    // Image resizing support: ![alt width height alignment](url)
    md = md.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (match, bracketContent, url) => {
      // Skip if it was already processed as video placeholder or something else
      if (bracketContent && typeof bracketContent === 'string' && bracketContent.trim().startsWith('video')) return match; 
      
      const params = parseImageParams(bracketContent);
      return renderImageHtml({
        url: url.trim(),
        alt: params.altText,
        isVaultImg: false,
        ...params
      });
    });
    
    // Hide code blocks (both block level ```...``` and inline code `...`) to avoid processing formulas inside code
    const tempBlocks = [];
    md = md.replace(/(```[\s\S]*?```|`[^`\n]+`)/g, (match) => {
      const placeholder = `__CODE_PLACEHOLDER_${tempBlocks.length}__`;
      tempBlocks.push({ placeholder, content: match });
      return placeholder;
    });

    // Helper for rendering video / YouTube / iframe embeds safely
    const mediaEmbedPlaceholders = [];
    const sanitizeEmbedUrl = (raw) => {
      const u = (raw || '').trim().replace(/^<|>$/g, '');
      if (!u) return '';
      if (/^(?:https?:\/\/|\/|\.\/|\.\.\/)/i.test(u)) return u;
      // Support bare domains typed into [iframe example.com] by upgrading to https://
      if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:[/:?#]|$)/.test(u)) return `https://${u}`;
      return '';
    };
    const renderVideoEmbed = (rawUrl, w, h) => {
      const u = sanitizeEmbedUrl(rawUrl);
      if (!u) return `<span class="preview-media-empty">[video url]</span>`;
      const width = w ? `${w}${/^\d+$/.test(String(w)) ? 'px' : ''}` : 'auto';
      const height = h ? `${h}${/^\d+$/.test(String(h)) ? 'px' : ''}` : 'auto';
      const style = `max-width:100%; width: ${width}; height: ${height}; margin: 10px 5px; border: 1px solid var(--text-primary); vertical-align: top;`;

      const ytMatch = u.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/);
      if (ytMatch) {
        return `<iframe src="https://www.youtube.com/embed/${ytMatch[1]}" style="${style} aspect-ratio: 16/9;" frameborder="0" loading="lazy" referrerpolicy="no-referrer" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
      }
      const vimeoMatch = u.match(/(?:https?:\/\/)?(?:www\.)?vimeo\.com\/(\d+)/);
      if (vimeoMatch) {
        return `<iframe src="https://player.vimeo.com/video/${vimeoMatch[1]}" style="${style} aspect-ratio: 16/9;" frameborder="0" loading="lazy" referrerpolicy="no-referrer" allowfullscreen></iframe>`;
      }
      const lower = u.toLowerCase();
      const type = lower.includes('.webm') ? 'video/webm' : lower.includes('.ogg') || lower.includes('.ogv') ? 'video/ogg' : 'video/mp4';
      return `<video controls loop muted playsinline crossorigin="anonymous" referrerpolicy="no-referrer" style="${style}"><source src="${u}" type="${type}">Your browser does not support the video tag.</video>`;
    };
    const renderIframeEmbed = (rawUrl, w, h) => {
      const u = sanitizeEmbedUrl(rawUrl);
      if (!u) return `<div class="preview-media-empty">[iframe url]</div>`;
      const safeW = w ? (/^\d+$/.test(String(w)) ? `${w}px` : String(w)) : '100%';
      const safeH = h ? (/^\d+$/.test(String(h)) ? `${h}px` : String(h)) : '480px';
      const style = `width: ${safeW}; max-width: 100%; height: ${safeH}; border: 1px solid var(--text-primary); display: block; margin: 12px 0; background: var(--bg-main);`;
      const escUrl = u.replace(/"/g, '&quot;');
      return `<div class="preview-iframe-wrap"><iframe src="${escUrl}" style="${style}" loading="lazy" referrerpolicy="no-referrer" allowfullscreen></iframe></div>`;
    };

    // Bracket DSL media embeds: [img ...], [video ...], [iframe ...] (outside code blocks)
    md = md.replace(/\[(img|video|iframe)(?:(?::|\s+)([^\]]*))?\]/gi, (match, kindRaw, bodyRaw) => {
      const kind = kindRaw.toLowerCase();
      const body = (bodyRaw || '').trim();
      const parts = body ? body.split(/\s+/) : [];
      const rawUrl = parts[0] || '';
      const restParts = parts.slice(1);

      let htmlSnippet = '';
      if (kind === 'img') {
        const cleanUrl = sanitizeEmbedUrl(rawUrl);
        if (!cleanUrl) {
          htmlSnippet = `<span class="preview-media-empty">[img url]</span>`;
        } else {
          const params = parseImageParams(restParts.join(' '));
          htmlSnippet = renderImageHtml({
            url: cleanUrl,
            alt: params.altText || 'image',
            isVaultImg: false,
            ...params,
          });
        }
      } else if (kind === 'video') {
        const dims = restParts.filter((t) => /^\d+(?:px|%)?$/i.test(t));
        htmlSnippet = renderVideoEmbed(rawUrl, dims[0] || null, dims[1] || null);
      } else {
        const dims = restParts.filter((t) => /^\d+(?:px|%|vh|vw)?$/i.test(t));
        htmlSnippet = renderIframeEmbed(rawUrl, dims[0] || null, dims[1] || null);
      }
      const placeholder = `MEDIAEMBEDA${mediaEmbedPlaceholders.length}A`;
      mediaEmbedPlaceholders.push({ placeholder, html: htmlSnippet, isBlock: kind === 'iframe' });
      return kind === 'iframe' ? `\n\n${placeholder}\n\n` : placeholder;
    });

    // Also support Markdown-style ![iframe](url) or ![iframe 800 500](url)
    md = md.replace(/!\[iframe(?:\s+(\d+(?:px|%)?))?(?:\s+(\d+(?:px|%)?))?\]\((.*?)\)/gi, (match, w, h, url) => {
      const placeholder = `MEDIAEMBEDA${mediaEmbedPlaceholders.length}A`;
      mediaEmbedPlaceholders.push({ placeholder, html: renderIframeEmbed(url, w, h), isBlock: true });
      return `\n\n${placeholder}\n\n`;
    });

    // Extract and hide math formulas
    const mathPlaceholders = [];
    
    // Extract display math: $$ ... $$
    md = md.replace(/\$\$([\s\S]*?)\$\$/g, (match, formula) => {
      const placeholder = `MATHBLOCKA${mathPlaceholders.length}A`;
      mathPlaceholders.push({ placeholder, formula, display: true });
      return placeholder;
    });

    // Extract inline math: $ ... $ (avoid empty ones or typical currency numbers like $10)
    md = md.replace(/\$([^$\n]+?)\$/g, (match, formula) => {
      if (!formula.trim() || /^\d+(\.\d+)?$/.test(formula.trim())) {
        return match;
      }
      const placeholder = `MATHINLINEA${mathPlaceholders.length}A`;
      mathPlaceholders.push({ placeholder, formula, display: false });
      return placeholder;
    });

    const restoreCodePlaceholders = (str) => {
      let out = str;
      for (const block of tempBlocks) {
        if (out.includes(block.placeholder)) {
          out = out.split(block.placeholder).join(block.content);
        }
      }
      return out;
    };

    const parseSizeVal = (raw) => {
      if (!raw) return '1em';
      const clean = raw.trim().replace(/^['"]|['"]$/g, '').trim();
      if (/^\d+(\.\d+)?$/.test(clean)) return `${clean}px`;
      return clean;
    };

    const applyInlineDslTags = (input, isInsideColor = false) => {
      let out = input;
      if (!isInsideColor) {
        // 1. Single-line closed color tags (multiline ones are handled separately as block containers)
        out = out.replace(
          /(?:\[|<)color\s*=\s*(?:[□■]\s*)?(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)?\s*(?:\]|>)([^\n]*?)(?:\[\/color\]|<\/color>)/gi,
          (match, val, content) => {
            const color = resolveThemeColorToken(val) || 'inherit';
            return `<span class="preview-color-line" style="color: ${color} !important;"><span class="preview-color-swatch" style="background-color: ${color};"></span>${content}</span>`;
          }
        );
      }
      // 2. Unclosed single-line color tags: close automatically at newline
      out = out.replace(
        /(?:\[|<)color\s*=\s*(?:[□■]\s*)?(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)?\s*(?:\]|>)([^\n]*)/gi,
        (match, val, content) => {
          const color = resolveThemeColorToken(val) || 'inherit';
          return `<span class="preview-color-line" style="color: ${color} !important;"><span class="preview-color-swatch" style="background-color: ${color};"></span>${content}</span>`;
        }
      );

      // Header explicit liner syntax: # Header [liner] or # Header [line]
      out = out.replace(/^(#{1,6}\s+[^\n]*?)\s*(?:\[|<)(?:liner|line)(?:\]|>)\s*$/gim, '$1 <!-- HAS_LINER -->');

      // Size tags
      out = out.replace(
        /(?:\[|<)size\s*=\s*['"]?([0-9a-zA-Z.%]+)['"]?\s*(?:\]|>)([\s\S]*?)(?:\[\/size\]|<\/size>)/gi,
        (match, val, content) => {
          const sz = parseSizeVal(val);
          return `<span class="preview-custom-size" style="font-size: ${sz} !important; line-height: inherit; display: inline;">${content}</span>`;
        }
      );
      out = out.replace(
        /(?:\[|<)size\s*=\s*['"]?([0-9a-zA-Z.%]+)['"]?\s*(?:\]|>)([^\n]*)/gi,
        (match, val, content) => {
          const sz = parseSizeVal(val);
          return `<span class="preview-custom-size" style="font-size: ${sz} !important; line-height: inherit; display: inline;">${content}</span>`;
        }
      );

      // Underline Tag Processing
      out = out.replace(
        /(?:\[|<)(?:u|underline)(?:\]|>)([\s\S]*?)(?:\[\/(?:u|underline)\]|<\/(?:u|underline)>)/gi,
        (match, content) => `<span class="preview-u" style="text-decoration: underline !important; text-underline-offset: 3px;">${content}</span>`
      );

      // Highlight ==text== Processing (Obsidian-style)
      out = out.replace(
        /==([^=\n][^\n]*?[^=\n]|[^=\n])==/g,
        (match, content) => `<mark class="preview-highlight">${content}</mark>`
      );

      // Explicit Liner / Line Divider Tag
      out = out.replace(/(?:\[|<)(?:line|liner|divider)(?:\]|>)/gi, '<hr class="preview-liner" />');

      // Strip any stray closing tags
      out = out.replace(/(?:\[\/color\]|<\/color>)/gi, '');
      out = out.replace(/(?:\[\/size\]|<\/size>)/gi, '');
      out = out.replace(/(?:\[\/(?:u|underline)\]|<\/(?:u|underline)>)/gi, '');
      out = out.replace(/\[\/sketch\]/gi, '');
      return out;
    };

    // Extract multiline closed [color=...]...[/color] BEFORE marked.parse so blank lines (\n\n) stay colored!
    const colorBlockPlaceholders = [];
    md = md.replace(
      /(?:\[|<)color\s*=\s*(?:[□■]\s*)?(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)?\s*(?:\]|>)((?:(?!(?:\[|<)color\s*=)[\s\S])*?)(?:\[\/color\]|<\/color>)/gi,
      (match, val, rawContent) => {
        if (!rawContent.includes('\n')) {
          // Single-line closed color stays inline inside its parent paragraph/list
          return match;
        }
        const color = resolveThemeColorToken(val) || 'inherit';
        const cleanBody = rawContent.replace(/^\r?\n/, '');
        const processedBody = restoreCodePlaceholders(applyInlineDslTags(cleanBody, true));
        const placeholder = `COLORBLOCKA${colorBlockPlaceholders.length}A`;
        colorBlockPlaceholders.push({ placeholder, color, markdownBody: processedBody });
        return `\n\n${placeholder}\n\n`;
      }
    );

    // Apply single-line & inline DSL tags, then restore code blocks before marked.parse
    md = applyInlineDslTags(md, false);
    md = restoreCodePlaceholders(md);

    // Extract and hide sketch blocks before Marked parses
    const sketchPlaceholders = [];
    md = md.replace(/\[sketch(?::([a-zA-Z0-9_-]+))?(?:\s+([a-zA-Z0-9_-]+))?(?:\s+(\d+))?(?:\s+(\d+))?(?:\s+([a-zA-Z0-9_-]+))?\]/gi, (match, id1, arg2, arg3, arg4, arg5) => {
      let id = id1 || null;
      let width = 300;
      let height = 300;

      const tokens = [arg2, arg3, arg4, arg5].filter(Boolean);
      const numTokens = [];
      const strTokens = [];

      for (const t of tokens) {
        if (/^\d+$/.test(t)) {
          numTokens.push(parseInt(t, 10));
        } else {
          strTokens.push(t);
        }
      }

      if (!id && strTokens.length > 0) {
        id = strTokens[0];
      }
      if (numTokens.length >= 2) {
        width = numTokens[0];
        height = numTokens[1];
      } else if (numTokens.length === 1) {
        width = numTokens[0];
        height = numTokens[0];
      }

      width = Math.max(100, Math.min(1600, width));
      height = Math.max(80, Math.min(2000, height));

      const placeholder = `SKETCHBLOCKA${sketchPlaceholders.length}A`;
      sketchPlaceholders.push({ placeholder, id, width, height, sketchIndex: sketchPlaceholders.length });
      return '\n\n' + placeholder + '\n\n';
    });

    // Ensure marked is configured for GFM
    if (typeof marked !== 'undefined') {
      marked.setOptions({
        gfm: true,
        breaks: true,
        headerIds: true
      });
      
      const renderer = new marked.Renderer();
      
      renderer.code = (arg1, arg2) => {
        let code = arg1;
        let language = arg2;
        
        // Handle new Marked API where first arg is an object { text, lang, escaped }
        if (typeof arg1 === 'object' && arg1 !== null) {
          code = arg1.text;
          language = arg1.lang;
        }
        
        const lang = (language || 'text').toLowerCase();
        if (typeof Prism !== 'undefined') {
          try {
            const prismLang = Prism.languages[lang];
            let highlighted;
            
            if (prismLang) {
              highlighted = Prism.highlight(code, prismLang, lang);
            } else {
              // Fallback to plain text with basic escaping
              highlighted = code
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
            }
            
            return `<pre class="language-${lang}"><code class="language-${lang}">${highlighted}</code></pre>`;
          } catch (e) {
            console.warn("Prism highlight error:", e);
          }
        }
        return `<pre class="language-text"><code>${code}</code></pre>`;
      };

      marked.setOptions({ renderer });

      let html = marked.parse(md);

      // Restore multiline color blocks with nested marked rendering so blank lines (\n\n) stay colored
      for (const cb of colorBlockPlaceholders) {
        let innerHtml = marked.parse(cb.markdownBody);
        const swatchHtml = `<span class="preview-color-swatch" style="background-color: ${cb.color};"></span>`;
        if (/(<(?:p|h[1-6]|li|blockquote)(?:\s[^>]*)?>)/i.test(innerHtml)) {
          innerHtml = innerHtml.replace(/(<(?:p|h[1-6]|li|blockquote)(?:\s[^>]*)?>)/i, `$1${swatchHtml}`);
        } else {
          innerHtml = `${swatchHtml}${innerHtml}`;
        }
        const wrapped = `<div class="preview-color-block" style="color: ${cb.color} !important;">${innerHtml}</div>`;
        html = html.split(`<p>${cb.placeholder}</p>`).join(wrapped);
        html = html.split(`<p>\n${cb.placeholder}\n</p>`).join(wrapped);
        html = html.split(cb.placeholder).join(wrapped);
      }

      html = html.replace(/<table([\s\S]*?)<\/table>/gi, '<div class="preview-table-wrap"><table$1</table></div>');
      
      // Render and restore math blocks using KaTeX if available
      if (typeof katex !== 'undefined') {
        for (const math of mathPlaceholders) {
          try {
            const rendered = katex.renderToString(math.formula, {
              displayMode: math.display,
              throwOnError: false
            });
            html = html.replace(math.placeholder, () => rendered);
          } catch (err) {
            console.error("KaTeX rendering error:", err);
            const fb = math.display 
              ? `<div class="katex-fallback">$$${math.formula}$$</div>` 
              : `<span class="katex-fallback">$${math.formula}$</span>`;
            html = html.replace(math.placeholder, () => fb);
          }
        }
      } else {
        for (const math of mathPlaceholders) {
          const fb = math.display 
            ? `<div class="katex-fallback" style="text-align: center; margin: 10px 0; font-family: var(--font-mono); opacity: 0.8;">$$${math.formula}$$</div>` 
            : `<code class="katex-fallback" style="font-family: var(--font-mono); opacity: 0.8;">$${math.formula}$</code>`;
          html = html.replace(math.placeholder, () => fb);
        }
      }

      // Render and restore sketch blocks cleanly (no code blocks or markdown mangling)
      for (const item of sketchPlaceholders) {
        const sketchHtml = this.renderPreviewSketchHtml(item);
        html = html.split(`<p>${item.placeholder}</p>`).join(sketchHtml);
        html = html.split(`<p>\n${item.placeholder}\n</p>`).join(sketchHtml);
        html = html.split(item.placeholder).join(sketchHtml);
      }

      // Restore [img], [video], and [iframe] embeds cleanly without marked underscoring URLs
      for (const m of mediaEmbedPlaceholders) {
        if (m.isBlock) {
          html = html.split(`<p>${m.placeholder}</p>`).join(m.html);
          html = html.split(`<p>\n${m.placeholder}\n</p>`).join(m.html);
        }
        html = html.split(m.placeholder).join(m.html);
      }
      
      // Brutalist Hack: marked makes checkboxes 'disabled' by default. 
      // We strip that so they are interactive and we can catch the click.
      html = html.replace(/<input disabled="" type="checkbox">/g, '<input type="checkbox">');
      html = html.replace(/<input checked="" disabled="" type="checkbox">/g, '<input checked="" type="checkbox">');
      
      // Image stability hack: force eager loading and sync decoding to minimize flicker during re-renders
      html = html.replace(/<img /g, '<img loading="eager" decoding="sync" referrerpolicy="no-referrer" ');
      
      // Video stability hack: also add no-referrer to videos
      html = html.replace(/<video /g, '<video referrerpolicy="no-referrer" ');

      // Replace headings marked with <!-- HAS_LINER -->
      html = html.replace(/<h([1-6])([^>]*)>([\s\S]*?)<!-- HAS_LINER -->\s*<\/h\1>/gi, (match, level, attrs, text) => {
        if (/class=["']/i.test(attrs)) {
          attrs = attrs.replace(/class=["']([^"']*)["']/i, 'class="$1 has-liner"');
        } else {
          attrs = `${attrs} class="has-liner"`;
        }
        return `<h${level}${attrs}>${text.trim()}</h${level}>`;
      });

      // Wikilink Detection [[Note Title]]
      html = html.replace(/\[\[(.*?)\]\]/g, (match, target) => {
        return `<a class="wikilink" data-target="${target.trim()}">${target.trim()}</a>`;
      });

      return html;
    }
    
    return md;
  }

  generateImageId() {
    return `img-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }

  renderPreviewSketchHtml(item) {
    const width = item.width || 300;
    const height = item.height || 300;
    const isNight = document.body.classList.contains('night-mode');

    let sketchData = null;
    const noteSketches = window.app?.currentNote?.sketches;
    if (item.id && noteSketches && noteSketches[item.id]) {
      sketchData = noteSketches[item.id];
    } else if (item.id && window.app?.sketchManager?.getSketchData(item.id)) {
      sketchData = window.app.sketchManager.getSketchData(item.id);
    } else if (item.id && window.app?.sketchManager?.widgets?.has(item.id)) {
      const w = window.app.sketchManager.widgets.get(item.id);
      sketchData = { id: item.id, width: w.width, height: w.height, strokes: w.strokes };
    }

    const strokes = sketchData && sketchData.strokes ? sketchData.strokes : [];
    let pathsHtml = '';

    for (const s of strokes) {
      pathsHtml += renderStrokeToSvg(s, isNight);
    }

    const displayId = (sketchData && sketchData.id) || item.id || 'SKETCH';
    const bgColor = (sketchData && sketchData.bgColor) || '#241f1a';

    return `<div class="sketch-preview-block" style="width: ${width}px; max-width: 100%; margin: 16px 0;">` +
      `<div class="sketch-preview-header"><span>SKETCH // ${displayId}</span><span>${width}×${height}</span></div>` +
      `<svg class="sketch-preview-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="background-color: ${bgColor}; width: 100%; height: auto; display: block;">${pathsHtml}</svg>` +
    `</div>`;
  }
}
