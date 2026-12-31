(async () => {
  const UI_BLOCK_TAGS = new Set(['card', 'box', 'grid', 'row', 'column', 'stack']);

  function stripTemplateDirectives(str) {
    let result = '';
    let i = 0;
    while (i < str.length) {
      if (str[i] === '{' && (str[i + 1] === '#' || str[i + 1] === '/' || str[i + 1] === ':')) {
        let depth = 1;
        i += 2;
        while (i < str.length && depth > 0) {
          if (str[i] === '{') depth++;
          else if (str[i] === '}') depth--;
          i++;
        }
        result += '\n';
      } else {
        result += str[i];
        i++;
      }
    }
    return result;
  }

  function extractUiBlockText(inner) {
    let cleaned = stripTemplateDirectives(inner);

    cleaned = cleaned.replace(/<row\b[^>]*>([\s\S]*?)<\/row>/gi, (_, rowContent) => {
      if (/<(?:box|grid|card|column|stack)\b/i.test(rowContent)) {
        return `\n${rowContent}\n`;
      }
      const rowText = rowContent
        .replace(/<spacer\b[^>]*\/>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return rowText ? `\n${rowText}\n` : '\n';
    });

    cleaned = cleaned
      .replace(/<(?:divider|AsyncImage)\b[^>]*\/>/gi, '\n')
      .replace(/<spacer\b[^>]*\/>/gi, ' ')
      .replace(/<[^>]+>/g, '\n');

    const lines = cleaned
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    return lines.length ? `\n\n${lines.join('\n')}\n\n` : '\n';
  }

  function replaceTopLevelUiBlocks(text) {
    let result = '';
    let i = 0;

    while (i < text.length) {
      const openStart = text.indexOf('<', i);
      if (openStart === -1) {
        result += text.slice(i);
        break;
      }

      const openMatch = text.slice(openStart).match(/^<([a-zA-Z][\w-]*)(\b[^>]*?)(\/?)>/);
      if (!openMatch) {
        result += text.slice(i, openStart + 1);
        i = openStart + 1;
        continue;
      }

      const tagName = openMatch[1];
      const lowerTag = tagName.toLowerCase();
      const isSelfClosing = openMatch[3] === '/';

      if (!UI_BLOCK_TAGS.has(lowerTag)) {
        result += text.slice(i, openStart + openMatch[0].length);
        i = openStart + openMatch[0].length;
        continue;
      }

      result += text.slice(i, openStart);

      if (isSelfClosing) {
        i = openStart + openMatch[0].length;
        continue;
      }

      let cursor = openStart + openMatch[0].length;
      let depth = 1;
      const tagRegex = new RegExp(`<(\\/?)${tagName}\\b[^>]*?(\\/?)>`, 'gi');
      tagRegex.lastIndex = cursor;

      let match;
      let closeStart = -1;
      let closeEnd = -1;
      while ((match = tagRegex.exec(text)) !== null) {
        const isClosing = match[1] === '/';
        const selfClose = match[2] === '/';
        if (selfClose) continue;
        if (isClosing) {
          depth--;
          if (depth === 0) {
            closeStart = match.index;
            closeEnd = tagRegex.lastIndex;
            break;
          }
        } else {
          depth++;
        }
      }

      if (closeStart === -1) {
        result += openMatch[0];
        i = cursor;
      } else {
        const inner = text.slice(cursor, closeStart);
        result += extractUiBlockText(inner);
        i = closeEnd;
      }
    }

    return result;
  }

  function cleanNonCodeSegment(segment) {
    let text = segment
      .replace(/<Cite\b[^>]*\/>/g, '')
      .replace(/<Cite\b[^>]*>[\s\S]*?<\/Cite>/g, '')
      .replace(/<(?:AsyncImage|divider|spacer)\b[^>]*\/>/gi, '');

    text = replaceTopLevelUiBlocks(text);

    return text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
  }

  function cleanAssistantMarkdown(raw) {
    const lines = raw.split('\n');
    const output = [];
    let buffer = [];
    let inFence = false;
    let fenceMarker = '';

    const flushBuffer = () => {
      if (buffer.length > 0) {
        output.push(cleanNonCodeSegment(buffer.join('\n')));
        buffer = [];
      }
    };

    for (const line of lines) {
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (!inFence) {
        if (fenceMatch) {
          flushBuffer();
          inFence = true;
          fenceMarker = fenceMatch[1][0];
          output.push(line);
        } else {
          buffer.push(line);
        }
      } else {
        output.push(line);
        const closePattern = new RegExp(`^\\s*${fenceMarker}{3,}\\s*$`);
        if (closePattern.test(line)) {
          inFence = false;
          fenceMarker = '';
        }
      }
    }

    flushBuffer();
    return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractVisibleMessages(chain) {
    const items = [];

    for (const node of chain) {
      const msg = node.message;
      if (!msg) continue;
      const role = msg.author?.role;

      if (role === 'tool') {
        items.push({ role: 'tool' });
        continue;
      }

      if (role !== 'user' && role !== 'assistant') continue;
      if (msg.metadata?.is_visually_hidden_from_conversation) continue;
      if (msg.recipient && msg.recipient !== 'all') continue;
      if (role === 'assistant' && msg.channel && msg.channel !== 'final') continue;

      const parts = msg.content?.parts;
      if (!Array.isArray(parts)) continue;

      const rawText = parts
        .map(p => (typeof p === 'string' ? p : (typeof p?.text === 'string' ? p.text : '')))
        .join('\n')
        .trim();

      if (!rawText) continue;

      items.push({
        role,
        rawText,
        endTurn: msg.end_turn
      });
    }

    const filtered = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.role === 'tool') continue;

      if (item.role === 'assistant') {
        let sawToolAfter = false;
        let hasLaterAssistantInTurn = false;
        for (let j = i + 1; j < items.length; j++) {
          if (items[j].role === 'user') break;
          if (items[j].role === 'tool') sawToolAfter = true;
          if (items[j].role === 'assistant') {
            hasLaterAssistantInTurn = true;
            break;
          }
        }
        if (hasLaterAssistantInTurn && (sawToolAfter || item.endTurn === false)) {
          continue;
        }
      }

      filtered.push(item);
    }

    return filtered;
  }

  function formatLocalIso(date) {
    const pad = n => String(n).padStart(2, '0');
    const offsetMin = -date.getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const absMin = Math.abs(offsetMin);
    const offsetHours = pad(Math.floor(absMin / 60));
    const offsetRemMin = pad(absMin % 60);
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
      `${sign}${offsetHours}:${offsetRemMin}`
    );
  }

  function yamlQuote(value) {
    return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
  }

  function buildFrontmatter({ title, sourceUrl, exportedAt, conversationId, messageCount }) {
    return [
      '---',
      `title: ${yamlQuote(title)}`,
      `source: ${yamlQuote(sourceUrl)}`,
      `exported_at: ${yamlQuote(exportedAt)}`,
      `conversation_id: ${yamlQuote(conversationId)}`,
      `message_count: ${messageCount}`,
      '---'
    ].join('\n');
  }

  try {
    const match = location.pathname.match(/\/c\/([a-zA-Z0-9-]+)/);
    if (!match) {
      return { ok: false, error: `URLから会話IDを取得できませんでした: ${location.pathname}` };
    }
    const convId = match[1];

    const sessionRes = await fetch('/api/auth/session', { credentials: 'include' });
    if (!sessionRes.ok) {
      return { ok: false, error: `セッション取得失敗: HTTP ${sessionRes.status}` };
    }
    const session = await sessionRes.json();
    const token = session.accessToken;
    if (!token) {
      return { ok: false, error: 'accessTokenが見つかりませんでした。' };
    }

    const convRes = await fetch(`/backend-api/conversation/${convId}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include'
    });
    if (!convRes.ok) {
      return { ok: false, error: `会話データ取得失敗: HTTP ${convRes.status}` };
    }

    const data = await convRes.json();
    const mapping = data.mapping || {};
    let nodeId = data.current_node;
    const chain = [];
    const visited = new Set();

    while (nodeId && mapping[nodeId] && !visited.has(nodeId)) {
      visited.add(nodeId);
      chain.push(mapping[nodeId]);
      nodeId = mapping[nodeId].parent;
    }
    chain.reverse();

    const visibleMessages = extractVisibleMessages(chain);
    const title = (data.title || document.title || 'chatgpt-conversation').trim();
    const sections = [`# ${title}\n`];
    let count = 0;

    for (const item of visibleMessages) {
      const text = item.role === 'assistant' ? cleanAssistantMarkdown(item.rawText) : item.rawText;
      if (!text) continue;

      const heading = item.role === 'user' ? '## User' : '## Assistant';
      sections.push(`${heading}\n\n${text}\n`);
      count++;
    }

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const sourceUrl = `${location.origin}${location.pathname}`;
    const frontmatter = buildFrontmatter({
      title,
      sourceUrl,
      exportedAt: formatLocalIso(now),
      conversationId: convId,
      messageCount: count
    });

    const md = `${frontmatter}\n\n${sections.join('\n---\n\n')}`;
    const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const filename = `${safeTitle}_${timestamp}.md`;

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    return { ok: true, count, filename };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
})();
