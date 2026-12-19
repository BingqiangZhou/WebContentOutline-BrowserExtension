'use strict';

/**
 * Per-site chatbot adapters — declarative data.
 *
 * Auto-detection (ARIA / data attributes / structure / selector discovery) in
 * chatbot-detector.ts runs first; the adapters below are the last-resort
 * fallback for sites whose DOM the cascade cannot read on its own. Adding or
 * repairing a site is a data edit here: list the hosts and the selectors.
 *
 * A site whose markup needs real logic (several generations of DOM) may add a
 * `detect()` that returns the selector set for the generation it finds.
 *
 * Each selector field is a comma-separated candidate list so that one class
 * name breaking after a site update does not break the whole adapter.
 */

export interface SelectorSet {
  userSelector: string;
  assistantSelector: string;
  sentinelSelector: string;
}

export interface SelectorResult extends SelectorSet {
  source?: string;
  _needsUserSelectorHint?: boolean;
}

export interface ChatbotAdapter extends SelectorSet {
  /** Stable identifier, used in diagnostics and tests. */
  id: string;
  /** Display name (options page, quick-enable list). */
  name: string;
  /**
   * Origins offered for one-click enabling and used to hint "click to enable"
   * on the toolbar icon. Omit for sites that are not chat-only (a github.com
   * page is usually not a chat).
   */
  origins?: string[];
  /**
   * Hostnames served by this adapter. A host matches itself and any
   * subdomain of it (`chatgpt.com` matches `www.chatgpt.com`).
   */
  hosts: string[];
  /** Custom detection that runs before the plain selectors. */
  detect?: () => SelectorResult | null;
}

export interface ChatbotProfile {
  userSelector: string;
  assistantSelector: string;
  headingContainer: string;
  sentinelSelector: string;
  source: string;
  _rootEl: Element | null;
  confidence: number;
}

export interface ChatbotTocItem {
  id: string;
  el: HTMLElement;
  text: string;
  level: number;
  source?: string; // 'user' | 'ai' — marks conversation turn origin
  _pos?: { left: number; top: number; right: number; bottom: number }; // internal: mirror-dedup only
}

export interface ChatbotBuildResult {
  items: ChatbotTocItem[];
  meta: {
    truncated: boolean;
    maxItems: number;
    totalCandidates: number;
    reason?: string;
  };
}

/**
 * DeepSeek stable semantic selectors. Shared by the adapter table and the
 * discovery strategy in chatbot-detector.ts so the class names live in one
 * place.
 */
export var DEEPSEEK_SELECTORS: SelectorSet = {
  userSelector: '.ds-message',
  assistantSelector: '.ds-markdown.ds-assistant-message-main-content, .ds-markdown',
  sentinelSelector: '.ds-message, .ds-markdown, .ds-think-content',
};

/** True when `hostname` is `host` or a subdomain of it. */
export function hostMatches(hostname: string, host: string): boolean {
  return hostname === host || hostname.endsWith('.' + host);
}

/** The adapter serving `hostname`, or null. First match wins. */
export function findChatbotAdapter(hostname: string): ChatbotAdapter | null {
  for (var i = 0; i < CHATBOT_ADAPTERS.length; i++) {
    var hosts = CHATBOT_ADAPTERS[i].hosts;
    for (var j = 0; j < hosts.length; j++) {
      if (hostMatches(hostname, hosts[j])) return CHATBOT_ADAPTERS[i];
    }
  }
  return null;
}

/** Gemini 2026 selector set (React/StyleX <section data-test-id="user-query" | "model-response">). */
var GEMINI_TESTID_SELECTORS: SelectorResult = {
  userSelector: '[data-test-id="user-query"]',
  assistantSelector: '[data-test-id="model-response"]',
  sentinelSelector: '[data-test-id="user-query"], [data-test-id="model-response"], [data-model-response-turn-id]',
  source: 'gemini-test-id',
};

/** Previous Gemini selector set (<user-query> / <model-response> Angular custom elements). */
var GEMINI_MODERN_SELECTORS: SelectorResult = {
  userSelector: 'user-query, user-query .query-text, user-query .query-text-line, user-query [data-test-id="user-query"], user-query .user-query-bubble-with-background',
  assistantSelector: 'model-response, model-response message-content, structured-content-container.model-response-text, model-response .model-response-text',
  sentinelSelector: 'user-query, model-response, conversation-turn, .conversation-container',
  source: 'gemini-custom-elements',
};

/** Gemini has shipped three DOM generations; pick whichever is on the page. */
function detectGemini(): SelectorResult | null {
  // 2026 Gemini: React/StyleX <section data-test-id="user-query" | "model-response">
  try {
    var testIdUser = document.querySelectorAll('[data-test-id="user-query"]');
    var testIdModel = document.querySelectorAll('[data-test-id="model-response"]');
    if (testIdUser.length >= 1 && (testIdModel.length >= 1 || hostMatches(location.hostname || '', 'gemini.google.com'))) {
      return GEMINI_TESTID_SELECTORS;
    }
  } catch (_) {}

  // Previous Gemini: Angular custom web components (<user-query> / <model-response>).
  // Allow user-query alone during the first turn while the model is still loading.
  try {
    var userQueries = document.querySelectorAll('user-query');
    var modelResponses = document.querySelectorAll('model-response');
    if (userQueries.length >= 1 && (modelResponses.length >= 1 || document.querySelector('conversation-turn, .conversation-container'))) {
      return GEMINI_MODERN_SELECTORS;
    }
    if (userQueries.length >= 1 && hostMatches(location.hostname || '', 'gemini.google.com')) {
      return GEMINI_MODERN_SELECTORS;
    }
  } catch (_) {}

  // Legacy Gemini: ms-chat-turn + data-turn-role
  try {
    var msTurns = document.querySelectorAll('ms-chat-turn');
    if (msTurns.length >= 1) {
      return {
        userSelector: '.chat-turn-container.user, .user-query-bubble-with-background, .query-content, [data-turn-role="user"]',
        assistantSelector: '.chat-turn-container.model, .response-container, [data-turn-role="model"]',
        sentinelSelector: 'ms-chat-turn, .chat-turn-container, [data-turn-role]',
        source: 'gemini-legacy',
      };
    }
  } catch (_) {}

  return null;
}

/** DeepSeek stable semantic selectors (.ds-message wraps both sides; .ds-markdown marks AI). */
function detectDeepSeek(): SelectorResult | null {
  try {
    var dsMarkdowns = document.querySelectorAll('.ds-markdown');
    if (dsMarkdowns.length < 1) return null;
    if (document.querySelector('.ds-message') === null) return null;
    return {
      userSelector: DEEPSEEK_SELECTORS.userSelector,
      assistantSelector: DEEPSEEK_SELECTORS.assistantSelector,
      sentinelSelector: DEEPSEEK_SELECTORS.sentinelSelector,
      source: 'deepseek-markdown',
    };
  } catch (_) {}
  return null;
}

/**
 * Hostname-independent DOM signature probes for sites whose markup uses
 * distinctive custom elements or semantic classes (Gemini, DeepSeek) that
 * generic role/testid discovery misses. Keeping them here keeps all site-
 * specific selector knowledge out of chatbot-detector.ts.
 */
export function detectKnownSignatures(): SelectorResult | null {
  // 2026 Gemini: <section data-test-id="user-query" | "model-response">
  try {
    var testIdUser = document.querySelectorAll('[data-test-id="user-query"]');
    var testIdModel = document.querySelectorAll('[data-test-id="model-response"]');
    if (testIdUser.length >= 1 && testIdModel.length >= 1) {
      return GEMINI_TESTID_SELECTORS;
    }
  } catch (_) {}

  // Previous Gemini custom elements (<user-query> + <model-response>): detect
  // ahead of generic class-pattern / alternation discovery so those fallbacks
  // cannot hijack Gemini with partial or hidden-node selectors.
  try {
    var userQueries = document.querySelectorAll('user-query');
    var modelResponses = document.querySelectorAll('model-response');
    if (userQueries.length >= 1 && modelResponses.length >= 1) {
      return GEMINI_MODERN_SELECTORS;
    }
  } catch (_) {}

  try {
    var msTurns = document.querySelectorAll('ms-chat-turn');
    if (msTurns.length >= 1) {
      var userTurns = document.querySelectorAll('.chat-turn-container.user, .user-query-bubble-with-background');
      var modelTurns = document.querySelectorAll('.chat-turn-container.model, .response-container');
      if (userTurns.length >= 1 || modelTurns.length >= 1) {
        return {
          userSelector: userTurns.length > 0
            ? '.chat-turn-container.user, .user-query-bubble-with-background, .query-content'
            : '.query-content, [data-turn-role="user"]',
          assistantSelector: modelTurns.length > 0
            ? '.chat-turn-container.model, .response-container'
            : '[data-turn-role="model"]',
          sentinelSelector: 'ms-chat-turn, .chat-turn-container, [data-turn-role]',
          source: 'gemini-web-component',
        };
      }
    }
  } catch (_) {}

  var deepseek = detectDeepSeek();
  if (deepseek) return deepseek;

  return null;
}

export var CHATBOT_ADAPTERS: ChatbotAdapter[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    origins: ['https://chatgpt.com'],
    hosts: ['chatgpt.com', 'chat.openai.com'],
    userSelector: '[data-message-author-role="user"]',
    assistantSelector: '[data-message-author-role="assistant"], .agent-turn',
    sentinelSelector: '[data-message-author-role], [data-testid^="conversation-turn-"], [data-message-id]',
  },
  {
    // DeepSeek: .ds-message wraps both user and AI; user = no .ds-markdown child.
    id: 'deepseek',
    name: 'DeepSeek',
    origins: ['https://chat.deepseek.com'],
    hosts: ['chat.deepseek.com'],
    userSelector: DEEPSEEK_SELECTORS.userSelector,
    assistantSelector: DEEPSEEK_SELECTORS.assistantSelector,
    sentinelSelector: DEEPSEEK_SELECTORS.sentinelSelector,
  },
  {
    // Claude: uses data-testid="user-message" (not "human-message") as of 2026
    id: 'claude',
    name: 'Claude',
    origins: ['https://claude.ai'],
    hosts: ['claude.ai'],
    userSelector: '[data-testid="user-message"], [data-testid="human-message"]',
    assistantSelector: '[data-testid="assistant-message"], .row-start-2, .font-claude-response',
    sentinelSelector: '[data-testid="user-message"], [data-testid="human-message"], [data-testid="assistant-message"], .row-start-2',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    origins: ['https://gemini.google.com'],
    hosts: ['gemini.google.com'],
    detect: detectGemini,
    userSelector: '[data-test-id="user-query"], .query-content, [data-turn-role="user"], .user-query-bubble-with-background, user-query .query-text',
    assistantSelector: '[data-test-id="model-response"], .response-container, [data-turn-role="model"], .chat-turn-container.model, model-response message-content, structured-content-container.model-response-text',
    sentinelSelector: '[data-test-id="user-query"], [data-test-id="model-response"], .query-content, .response-container, [data-turn-role], ms-chat-turn, .chat-turn-container, user-query, model-response',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    origins: ['https://www.kimi.com', 'https://kimi.moonshot.cn'],
    hosts: ['kimi.com', 'kimi.moonshot.cn', 'kimi.ai'],
    userSelector: '.message-user, [class*="user-message"]',
    assistantSelector: '.message-assistant, [class*="assistant-message"]',
    sentinelSelector: '.message-user, .message-assistant',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    origins: ['https://www.perplexity.ai'],
    hosts: ['perplexity.ai'],
    userSelector: '[class*="user-query"], [class*="UserQuery"], div.query-user',
    assistantSelector: '[class*="prose"], [class*="Perplexity"]',
    sentinelSelector: '[class*="user-query"], [class*="prose"]',
  },
  {
    // Grok (grok.com / x.ai)
    id: 'grok',
    name: 'Grok',
    origins: ['https://grok.com'],
    hosts: ['grok.com', 'x.ai'],
    userSelector: '[class*="user-message"], [data-testid*="user"]',
    assistantSelector: '[class*="assistant"], [class*="bot-message"], [data-testid*="assistant"]',
    sentinelSelector: '[class*="user-message"], [class*="assistant"], [class*="bot-message"]',
  },
  {
    id: 'mistral',
    name: 'Mistral Le Chat',
    origins: ['https://chat.mistral.ai'],
    hosts: ['chat.mistral.ai'],
    userSelector: '[class*="user-message"], [class*="human-message"]',
    assistantSelector: '[class*="assistant-message"], [class*="bot-message"]',
    sentinelSelector: '[class*="user-message"], [class*="assistant-message"]',
  },
  {
    id: 'notebooklm',
    name: 'NotebookLM',
    origins: ['https://notebooklm.google.com'],
    hosts: ['notebooklm.google.com'],
    userSelector: '.from-user-message-inner-content, [class*="user-query"]',
    assistantSelector: '.to-user-message-inner-content, [class*="response-container"]',
    sentinelSelector: '.from-user-message-inner-content, .to-user-message-inner-content',
  },
  {
    // Qwen / Tongyi (domestic + international chat.qwen.ai)
    id: 'qwen',
    name: 'Qwen',
    origins: ['https://chat.qwen.ai', 'https://tongyi.aliyun.com', 'https://qianwen.aliyun.com'],
    hosts: ['chat.qwen.ai', 'tongyi.aliyun.com', 'qianwen.aliyun.com'],
    userSelector: '[class*="user-msg"], [class*="user-message"], [data-role="user"]',
    assistantSelector: '[class*="bot-msg"], [class*="assistant-message"], [class*="ai-msg"], [data-role="assistant"]',
    sentinelSelector: '[class*="user-msg"], [class*="bot-msg"], [class*="ai-msg"], [class*="user-message"], [class*="assistant-message"]',
  },
  {
    // Doubao (ByteDance)
    id: 'doubao',
    name: 'Doubao',
    origins: ['https://www.doubao.com'],
    hosts: ['doubao.com'],
    userSelector: '[data-testid="send_message"], [class*="send-message"], [class*="user-message"]',
    assistantSelector: '[data-testid="receive_message"], [class*="receive-message"], [class*="assistant-message"]',
    sentinelSelector: '[data-testid="send_message"], [data-testid="receive_message"], [class*="message-content"]',
  },
  {
    // Tencent Yuanbao
    id: 'yuanbao',
    name: 'Yuanbao',
    origins: ['https://yuanbao.tencent.com'],
    hosts: ['yuanbao.tencent.com'],
    userSelector: '[class*="agent-chat__bubble--human"], [class*="human-message"], [class*="user-message"]',
    assistantSelector: '[class*="agent-chat__bubble--ai"], [class*="assistant-message"], .hyc-content-markdown',
    sentinelSelector: '[class*="agent-chat__bubble"], .hyc-content-markdown',
  },
  {
    // ChatGLM / Z.ai (Zhipu)
    id: 'chatglm',
    name: 'ChatGLM / Z.ai',
    origins: ['https://chatglm.cn', 'https://chat.z.ai'],
    hosts: ['chatglm.cn', 'chat.z.ai'],
    userSelector: '[class*="user-message"], [class*="question-content"], [data-role="user"]',
    assistantSelector: '[class*="assistant-message"], [class*="answer-content"], [class*="markdown-body"]',
    sentinelSelector: '[class*="user-message"], [class*="assistant-message"], [class*="question-content"], [class*="answer-content"]',
  },
  {
    // Poe
    id: 'poe',
    name: 'Poe',
    origins: ['https://poe.com'],
    hosts: ['poe.com'],
    userSelector: '[class*="Message_humanMessageBubble"], [class*="humanMessage"]',
    assistantSelector: '[class*="Message_botMessageBubble"], [class*="botMessage"]',
    sentinelSelector: '[class*="Message_humanMessageBubble"], [class*="Message_botMessageBubble"]',
  },
  {
    // Google AI Studio
    id: 'aistudio',
    name: 'Google AI Studio',
    origins: ['https://aistudio.google.com'],
    hosts: ['aistudio.google.com'],
    userSelector: 'ms-chat-turn [data-turn-role="User"], .chat-turn-container.user, [data-turn-role="user"]',
    assistantSelector: 'ms-chat-turn [data-turn-role="Model"], .chat-turn-container.model, [data-turn-role="model"]',
    sentinelSelector: 'ms-chat-turn, .chat-turn-container, [data-turn-role]',
  },
  {
    // GitHub Copilot Chat (github.com with /copilot path)
    id: 'github-copilot',
    name: 'GitHub Copilot',
    hosts: ['github.com'],
    userSelector: '[class*="copilot-user"], [class*="CopilotUserMessage"]',
    assistantSelector: '[class*="copilot-assistant"], [class*="CopilotAssistantMessage"], [class*="SuggestedAction"]',
    sentinelSelector: '[class*="copilot-user"], [class*="copilot-assistant"], [class*="Copilot"]',
  },
  {
    // Agnes AI: a Next.js + Ant Design chat app that renders turns as Tailwind
    // utility-class divs — no headings, no role=log/feed, no data-message
    // attributes — so the ARIA/data/structure cascade and selector discovery
    // all miss it. User turns are right-aligned (justify-end); assistant turns
    // are not. The outline is the list of user prompts.
    id: 'agnes',
    name: 'Agnes AI',
    origins: ['https://app.agnes-ai.com'],
    hosts: ['agnes-ai.com'],
    userSelector: '.animate-message-in.group.justify-end',
    assistantSelector: '.animate-message-in.group:not(.justify-end)',
    sentinelSelector: '.animate-message-in.group',
  },
];
