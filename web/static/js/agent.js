/* agent.js — the provider boundary for the homepage chat panel.
 *
 * This is the ONLY file that knows what "the agent" is. The DOM layer
 * (chat.js) just calls agent.send(text) and renders whatever { text } comes
 * back, so swapping the mock for a real model is a change confined to
 * createAgent() at the bottom of this file. No markup, CSS, or chat.js edits.
 *
 * Client contract — every provider must return:
 *   {
 *     id:    string,           // 'mock' | 'remote' | ...
 *     label: string,           // short badge text for the terminal titlebar
 *     send:  function (message, history) -> Promise<Reply>
 *   }
 *
 * Reply shape — provider-agnostic on purpose:
 *   { text: string, meta?: object }
 *
 * send() takes an optional third argument, opts, currently:
 *   { onToken: function (chunkString) }
 * Providers that stream call onToken as text arrives and still resolve the
 * Promise once with the full text, so non-streaming providers keep working
 * unchanged. chat.js uses onToken to type the answer out live.
 *
 * ---------------------------------------------------------------------------
 * How the remote provider is wired (done — kept here as the map):
 *
 *   Browser  ->  POST /api/chat  ->  Go handler  ->  OpenRouter
 *
 * The API key, the model name and the system prompt all live server-side in
 * internal/agent/. This bundle receives neither the key nor the prompt, and
 * never contacts OpenRouter directly — the browser only ever talks to our own
 * origin, which is what keeps both out of reach of anyone reading the page.
 * ---------------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  /* ---------------------------------------------------------------------
   * Mock provider
   * Canned, keyword-matched replies with a synthetic "thinking" delay so the
   * UI exercises its real pending/disabled states. Replace freely.
   * ------------------------------------------------------------------- */

  var RULES = [
    {
      match: /^(hi|hey|hello|sup|yo|howdy)\b/i,
      text: 'hey.\n\nquick heads up — no model is wired to this panel yet. ' +
            'these are canned replies, but the interface around them is real.\n\n' +
            "type 'help' to see what the mock knows about."
    },
    {
      match: /help|what can|commands|options/i,
      text: "mock agent — keyword matches only. try asking about:\n" +
            "  · belt tune\n" +
            "  · the VIN decoder\n" +
            "  · classic car provenance\n" +
            "  · justin\n" +
            "  · how this chat works"
    },
    {
      match: /belt\s*tune|tension|timing belt/i,
      text: "Belt Tune — tunes timing-belt tension by ear, from the phone's mic.\n\n" +
            "Built for Ferrari and Ducati owners who'd rather trust their ears " +
            "than a gauge. It's a quiet cult favorite.\n" +
            "→ App Store: belttune"
    },
    {
      match: /\bvin\b|nhtsa|wmi|decode|mcp/i,
      text: "VIN Decode MCP — an MCP server that lets LLMs decode a VIN into " +
            "year, make, model and WMI data using NHTSA public datasets.\n\n" +
            "Python. Published on PyPI as vin-decode-mcp."
    },
    {
      match: /provenance|classic car|collectible|chain of custody|ownership/i,
      text: "Classic Car Provenance — the flagship, still in development.\n\n" +
            "A tamper-evident ownership and history ledger for collectible cars: " +
            "documents, service records, and chain of custody in one place.\n\n" +
            "Swift · SwiftUI · SwiftData · CoreML · PyTorch"
    },
    {
      match: /\bwho\b|about|justin|experience|background|work/i,
      text: "Justin Oakes — iOS, deep learning and systems engineer, independent " +
            "builder.\n\nPreviously: Apple, Big Nerd Ranch, Root, Loves.\n" +
            "Currently building, and open to work."
    },
    {
      match: /openrouter|claude|anthropic|\bllm\b|\bai\b|model|gpt|wire/i,
      text: "how this panel works:\n\n" +
            "chat.js owns the DOM. agent.js owns the brain. The two only meet at " +
            "send(message) -> Promise<{ text }>, so the mock and a real model " +
            "are interchangeable.\n\n" +
            "Next step is a server route that holds the key and proxies to " +
            "OpenRouter or Anthropic — no key ever reaches the browser."
    },
    {
      match: /contact|hire|email|reach|talk/i,
      text: "Best ways to reach Justin: github.com/joakes90 or huggingface.com/joakes90.\n\n" +
            "(The mock can't send mail. Yet.)"
    }
  ];

  var FALLBACK = [
    "no agent behind this yet — that's a canned reply.\n\n" +
    "the plumbing is real though: swap the provider in agent.js and this " +
    "same input box talks to a model.\n\ntype 'help' for what the mock knows.",
    "mock response.\n\nkeyword matches: belt tune, VIN, provenance, justin, " +
    "how this chat works. everything else falls through to filler.",
    "still nothing but strings over here.\n\nthe interesting part lands later — " +
    "a server route holding the API key, then OpenRouter or Claude behind it."
  ];

  var fallbackIndex = 0;

  function replyFor(message) {
    var text = (message || '').trim();
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].match.test(text)) {
        return RULES[i].text;
      }
    }
    var out = FALLBACK[fallbackIndex % FALLBACK.length];
    fallbackIndex += 1;
    return out;
  }

  function createMockAgent(config) {
    var delay = (config && config.delay) || 480;

    return {
      id: 'mock',
      label: 'MOCK',
      send: function (message) {
        return new Promise(function (resolve) {
          global.setTimeout(function () {
            resolve({
              text: replyFor(message),
              meta: { provider: 'mock' }
            });
          }, delay);
        });
      }
    };
  }

  /* ---------------------------------------------------------------------
   * Remote provider
   *
   * Streams from our own /api/chat route. The route holds the OpenRouter key
   * and the system prompt; nothing here knows either. Responses arrive as
   * Server-Sent Events (see internal/handlers/chat.go for the event shapes).
   * ------------------------------------------------------------------- */

  /* Human-readable messages for the statuses the server can return.
   * Kept generic on purpose — the server sends a generic body too, so there
   * is no internal detail to leak here either. */
  var STATUS_MESSAGES = {
    429: 'too many requests — give it a minute and try again.',
    503: 'the agent is not configured on this server.',
    400: 'that message was rejected — try something shorter.'
  };

  /* Pull role/content pairs off the history chat.js keeps, keeping only the
   * two roles the server accepts. The server validates this again; doing it
   * here just avoids sending a request we know will be a 400. */
  function toWire(message, history) {
    var out = [];
    var list = history || [];

    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || typeof m.content !== 'string') { continue; }
      if (m.role !== 'user' && m.role !== 'assistant') { continue; }
      out.push({ role: m.role, content: m.content });
    }

    out.push({ role: 'user', content: message });
    return out;
  }

  /* Parse one SSE block (the text between blank lines) into an
   * onEvent(event, payload) call. The payload is JSON, which is why newlines
   * in the model's text cannot break the framing. */
  function parseSSEBlock(block, onEvent) {
    var name = 'message';
    var data = '';
    var lines = block.split('\n');

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('event:') === 0) {
        name = line.slice(6).trim();
      } else if (line.indexOf('data:') === 0) {
        data += line.slice(5).trim();
      }
    }

    if (!data) { return; }

    var payload;
    try {
      payload = JSON.parse(data);
    } catch (e) {
      return; /* skip a frame we cannot read */
    }
    onEvent(name, payload);
  }

  /* Consume a fetch body as SSE. Events are separated by a blank line; what
   * follows the last one is an incomplete frame and stays buffered until more
   * bytes arrive. */
  function readSSE(response, onEvent) {
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';

    function pump() {
      return reader.read().then(function (result) {
        if (result.done) { return; }

        buffer += decoder.decode(result.value, { stream: true });

        var blocks = buffer.split('\n\n');
        buffer = blocks.pop(); /* keep the trailing partial frame */

        for (var i = 0; i < blocks.length; i++) {
          parseSSEBlock(blocks[i], onEvent);
        }
        return pump();
      });
    }

    return pump();
  }

  function createRemoteAgent(config) {
    var cfg = config || {};
    var endpoint = cfg.endpoint || '/api/chat';

    return {
      id: 'remote',
      label: cfg.label || 'agent',

      send: function (message, history, opts) {
        var onToken = opts && opts.onToken;
        var text = '';
        var finished = false;
        var failure = null;

        return fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ messages: toWire(message, history) })
        }).then(function (response) {
          if (!response.ok) {
            var msg = STATUS_MESSAGES[response.status] ||
                      'the agent could not answer (HTTP ' + response.status + ').';
            throw new Error(msg);
          }
          if (!response.body) {
            throw new Error('this browser cannot stream the response.');
          }

          return readSSE(response, function (event, payload) {
            if (event === 'delta') {
              if (payload && typeof payload.text === 'string') {
                text += payload.text;
                if (onToken) { onToken(payload.text); }
              }
              return;
            }
            if (event === 'error') {
              /* Generic message from the server; `partial` says whether some
               * of the answer already reached us. */
              failure = new Error((payload && payload.message) || 'the agent failed.');
              failure.partial = !!(payload && payload.partial);
              return;
            }
            if (event === 'done') {
              finished = true;
            }
          });
        }).then(function () {
          if (failure) {
            /* Keep whatever streamed before the break rather than throwing
             * it away — a half answer the user can see beats a blank panel,
             * as long as it is visibly marked as incomplete. */
            if (text) {
              return { text: text + '\n\n[' + failure.message + ']', meta: { partial: true } };
            }
            throw failure;
          }
          if (!finished && !text) {
            throw new Error('the agent returned nothing.');
          }
          return { text: text, meta: { provider: 'remote' } };
        });
      }
    };
  }

  /* ---------------------------------------------------------------------
   * Factory — the single swap point.
   * ------------------------------------------------------------------- */

  function createAgent(config) {
    var cfg = config || {};

    switch (cfg.provider) {
      case 'remote':
        return createRemoteAgent(cfg);
      case 'mock':
      default:
        return createMockAgent(cfg);
    }
  }

  global.Agent = {
    create: createAgent,
    createMock: createMockAgent,
    createRemote: createRemoteAgent
  };
}(window));