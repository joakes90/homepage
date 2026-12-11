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
 * ---------------------------------------------------------------------------
 * Wiring up a real model later (OpenRouter / Anthropic), roughly:
 *
 *   1. Add a server route (e.g. POST /api/agent in internal/handlers/) that
 *      holds the API key and forwards the conversation upstream. Do NOT put
 *      a key in this bundle — this file ships to the browser.
 *   2. Point createRemoteAgent() at that route instead of throwing.
 *   3. Flip data-provider="mock" to data-provider="remote" on #agent-terminal
 *      in web/templates/home.html. Done.
 *
 * Streaming: if you later want token-by-token output, give send() an optional
 * onToken callback in handlers and have chat.js append to the pending line as
 * tokens arrive. Promise<Reply> stays valid for non-streaming providers.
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
   * Remote provider — deliberately unimplemented.
   *
   * The stub exists so the shape is documented and so wiring it up early
   * fails loudly instead of silently returning nothing. When the server route
   * lands, replace the throw with a fetch to it.
   * ------------------------------------------------------------------- */

  function createRemoteAgent(config) {
    throw new Error(
      'agent: createRemoteAgent is not implemented yet. ' +
      'Add a server route and return its response here. Config: ' +
      JSON.stringify(config || {})
    );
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
    createMock: createMockAgent
  };
}(window));