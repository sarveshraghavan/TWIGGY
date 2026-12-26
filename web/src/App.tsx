import React, { useEffect, useRef, useState } from "react";
import {
  Bot,
  CheckCircle2,
  Clock,
  LogOut,
  Mic,
  MicOff,
  Send,
  Settings,
  ShoppingBag,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wrench,
  Zap,
} from "lucide-react";

interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  budget: number;
}

interface CartItem {
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  estimated_eta_minutes: number | null;
}

interface Order {
  id: string;
  restaurant_name: string;
  status: string;
  items: Array<{ dish_id: string; dish_name: string; quantity: number; line_total: number }>;
  total: number;
  delivery_address: string;
  eta_minutes: number;
}

interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  duration_ms?: number;
}

interface ParsedHints {
  detected_terms: string[];
  language_style: string;
}

interface UsageStats {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "status";
  content: string;
  tools?: ToolTrace[];
  hints?: ParsedHints;
  provider?: string;
  failover_reason?: string;
  usage?: UsageStats;
  latency_ms?: number;
  streaming?: boolean;
  orderStatus?: { id: string; restaurant_name: string; status: string; eta_minutes: number };
}

interface SearchRestaurantCard {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  estimated_eta_minutes: number;
  sample_dishes: Array<{
    id: string;
    name: string;
    price: number;
    spice_level: number;
    prep_minutes?: number;
    veg_type: "veg" | "egg" | "nonveg";
    jain_friendly: boolean;
    rating?: number;
  }>;
}

interface PreviewOrderCard {
  confirmation_id: string;
  expires_at: string;
  restaurant_name: string;
  items: CartItem[];
  total: number;
  delivery_address: string;
  estimated_eta_minutes: number | null;
  requires_high_value_confirmation: boolean;
  high_value_warning?: string | null;
}

interface QuickPick {
  dish_id: string;
  name: string;
  restaurant_name: string;
  price: number;
  eta_minutes: number;
}

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGENS = ["peanut", "dairy", "egg", "gluten", "shellfish", "soy", "tree_nut"];
const ORDER_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

const QUICK_PROMPTS = [
  "Machan, order something spicy under 300 bucks, no peanuts",
  "Bhaiya, kuch teekha bhejo 30 mins mein",
  "Bina pyaz lehsun ka kuch mild bhejo",
  "Order my usual",
  "Yes, confirm and place the order",
];

const SWEET_OR_BEVERAGE_RE =
  /\b(dessert|desserts|sweet|sweets|beverage|beverages|drink|drinks|ice\s*cream|rasmalai|gulab\s*jamun|cake|lassi|chai|coffee|halwa|kheer|brownie|shake|milkshake|juice|falooda|kulfi|jalebi|coke|cola|coca-cola|soda|buttermilk|chaas|nimbu|lemonade|tea|mojito|water)\b/i;

function isSweetOrBeverage(dishName: string, cuisine?: string): boolean {
  return SWEET_OR_BEVERAGE_RE.test(dishName) || SWEET_OR_BEVERAGE_RE.test(cuisine || "");
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(<strong key={`${keyPrefix}-b-${idx++}`}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(<code key={`${keyPrefix}-c-${idx++}`}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      parts.push(<em key={`${keyPrefix}-i-${idx++}`}>{tok.slice(1, -1)}</em>);
    }
    lastIndex = match.index + tok.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function renderMarkdown(text: string): React.ReactNode {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let blockIdx = 0;

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push(<ul key={`ul-${blockIdx++}`}>{listItems}</ul>);
      listItems = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      listItems.push(
        <li key={`li-${i}`}>{renderInlineMarkdown(bulletMatch[1], `li-${i}`)}</li>
      );
    } else {
      flushList();
      blocks.push(<p key={`p-${blockIdx++}`}>{renderInlineMarkdown(trimmed, `p-${i}`)}</p>);
    }
  }
  flushList();
  return <div className="md-content">{blocks}</div>;
}

function getFoodThumb(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("biryani") || lower.includes("pulao")) {
    return "/images/biryani.jpg";
  }
  if (
    lower.includes("noodle") ||
    lower.includes("manchurian") ||
    lower.includes("fried rice") ||
    lower.includes("schezwan") ||
    lower.includes("rice")
  ) {
    return "/images/fried_rice.jpg";
  }
  if (
    lower.includes("gulab") ||
    lower.includes("halwa") ||
    lower.includes("cake") ||
    lower.includes("ice") ||
    lower.includes("kheer") ||
    lower.includes("jamun") ||
    lower.includes("brownie") ||
    lower.includes("sweet")
  ) {
    return "/images/dessert.jpg";
  }
  if (
    lower.includes("chaat") ||
    lower.includes("samosa") ||
    lower.includes("bhature") ||
    lower.includes("chole") ||
    lower.includes("pav") ||
    lower.includes("tikki") ||
    lower.includes("panipuri")
  ) {
    return "/images/chaat.jpg";
  }
  if (lower.includes("dosa") || lower.includes("idli") || lower.includes("uttapam")) {
    return "/images/chaat.jpg";
  }
  if (lower.includes("paneer") || lower.includes("curry") || lower.includes("masala") || lower.includes("dal")) {
    return "/images/biryani.jpg";
  }
  if (lower.includes("thali") || lower.includes("meal")) {
    return "/images/biryani.jpg";
  }
  return "/images/chaat.jpg";
}

export default function App() {
  const [token, setToken] = useState<string>(() => localStorage.getItem("twiggy_token") || "");
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authError, setAuthError] = useState("");

  // Auth form state
  const [email, setEmail] = useState("demo@twiggy.in");
  const [password, setPassword] = useState("twiggy123");
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<UserProfile["diet"]>("veg");
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>(["peanut"]);
  const [budget, setBudget] = useState(500);

  // App state
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Namaste! I'm Genie, your Twiggy AI food assistant. Tell me what you're craving (English, Hinglish, or Tanglish) — I'll respect your diet & allergies, show you a cart preview, and wait for your confirmation before placing any order.",
    },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [quickPicks, setQuickPicks] = useState<QuickPick[]>([]);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [groupLink, setGroupLink] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "hi-IN" | "ta-IN">("en-IN");
  const [voiceOut, setVoiceOut] = useState(false);
  const [viewMode, setViewMode] = useState<"customer" | "evaluator">("customer");
  const [placedConfIds, setPlacedConfIds] = useState<Record<string, string>>({});
  const [submittingConfIds, setSubmittingConfIds] = useState<Record<string, boolean>>({});
  const [refreshedPreviews, setRefreshedPreviews] = useState<Record<string, PreviewOrderCard>>({});
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [nudge, setNudge] = useState<{
    label: string;
    slot_prefix?: string;
    dish_id?: string;
    dish_name?: string;
    restaurant_id?: string;
    price?: number;
    eta_minutes?: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const lastOrderStatusRef = useRef<Record<string, string>>({});

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function apiFetch(path: string, init: RequestInit = {}) {
    const res = await fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers || {}),
      },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.error || "Request failed");
    return data;
  }

  useEffect(() => {
    if (!token) return;
    localStorage.setItem("twiggy_token", token);
    Promise.all([
      apiFetch("/api/profile"),
      apiFetch("/api/cart"),
      apiFetch("/api/orders"),
      apiFetch(`/api/nudge?hour=${new Date().getHours()}`),
      apiFetch("/api/restaurants?max_eta_minutes=30&limit=6"),
    ])
      .then(([p, c, o, n, r]) => {
        setUser(p.user);
        setCart(c);
        setOrders(o.orders || []);
        setNudge(n);
        const picks: QuickPick[] = [];
        const seenPickNames = new Set<string>();
        for (const rest of (r.restaurants || []) as Array<
          SearchRestaurantCard & { travel_minutes?: number }
        >) {
          const d =
            rest.sample_dishes?.find(
              (dish) =>
                !isSweetOrBeverage(dish.name, rest.cuisine) &&
                !seenPickNames.has(dish.name.toLowerCase())
            ) ||
            rest.sample_dishes?.find((dish) => !seenPickNames.has(dish.name.toLowerCase()));
          if (d) {
            seenPickNames.add(d.name.toLowerCase());
            picks.push({
              dish_id: d.id,
              name: d.name,
              restaurant_name: rest.name,
              price: d.price,
              eta_minutes: rest.estimated_eta_minutes,
            });
          }
          if (picks.length >= 3) break;
        }
        setQuickPicks(picks);
      })
      .catch(() => {
        setToken("");
        localStorage.removeItem("twiggy_token");
      });
  }, [token]);

  // Live order tracking via SSE (updates tracker AND pushes status chips into chat feed)
  useEffect(() => {
    if (!token) return;
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener("snapshot", (ev) => {
      try {
        const list: Order[] = JSON.parse((ev as MessageEvent).data);
        setOrders(list);
        for (const o of list) {
          lastOrderStatusRef.current[o.id] = o.status;
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener("order_update", (ev) => {
      try {
        const updated: Order = JSON.parse((ev as MessageEvent).data);
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === updated.id);
          if (exists) return prev.map((o) => (o.id === updated.id ? updated : o));
          return [updated, ...prev];
        });
        const prevStatus = lastOrderStatusRef.current[updated.id];
        if (prevStatus !== updated.status) {
          lastOrderStatusRef.current[updated.id] = updated.status;
          const labelMap: Record<string, string> = {
            PLACED: "Order placed",
            ACCEPTED: "Restaurant accepted your order",
            PREPARING: "Chef is preparing your food",
            OUT_FOR_DELIVERY: "Rider is out for delivery",
            DELIVERED: "Order delivered! Enjoy your meal",
            CANCELLED: "Order cancelled",
          };
          setMessages((prev) => [
            ...prev,
            {
              id: `status_${updated.id}_${updated.status}_${Date.now()}`,
              role: "status",
              content: `${labelMap[updated.status] || updated.status} · ${updated.restaurant_name} (${updated.id})`,
              orderStatus: {
                id: updated.id,
                restaurant_name: updated.restaurant_name,
                status: updated.status,
                eta_minutes: updated.eta_minutes,
              },
            },
          ]);
        }
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [token]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        authMode === "login"
          ? { email, password }
          : { email, password, name, city, diet, allergens: selectedAllergens, budget };
      const data = await apiFetch(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  function logout() {
    setToken("");
    setUser(null);
    localStorage.removeItem("twiggy_token");
  }

  async function sendMessage(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setInput("");
    setVoiceStatus(null);
    setSending(true);

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: "user", content: text };
    const assistantId = `a_${Date.now()}`;
    const history = messages
      .filter((m): m is ChatMessage & { role: "user" | "assistant" } => m.id !== "welcome" && m.role !== "status")
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "Thinking...", tools: [], streaming: true },
    ]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: text, history, stream: true }),
      });

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "message";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("event: ")) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith("data: ")) {
            const data = JSON.parse(line.slice(6));
            if (currentEvent === "parsed_hints") {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, hints: data } : m))
              );
            } else if (currentEvent === "tool_call") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, tools: [...(m.tools || []), { name: data.name, args: data.args }] }
                    : m
                )
              );
            } else if (currentEvent === "tool_result") {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  const tools = [...(m.tools || [])];
                  let idx = -1;
                  for (let i = tools.length - 1; i >= 0; i--) {
                    if (tools[i].name === data.name && tools[i].result === undefined) {
                      idx = i;
                      break;
                    }
                  }
                  if (idx >= 0) tools[idx] = data;
                  return { ...m, tools };
                })
              );
              if (data.name === "place_order" && !data.isError && data.result?.id) {
                const latestPreviewConf = (() => {
                  for (let mi = messages.length - 1; mi >= 0; mi--) {
                    const p = [...(messages[mi].tools || [])]
                      .reverse()
                      .find((t) => t.name === "preview_order" && !t.isError && t.result);
                    const cid = (p?.result as { confirmation_id?: string } | undefined)?.confirmation_id;
                    if (cid) return cid;
                  }
                  return null;
                })();
                if (latestPreviewConf) {
                  setPlacedConfIds((prev) => ({ ...prev, [latestPreviewConf]: String(data.result.id) }));
                }
              }
            } else if (currentEvent === "cart_update") {
              setCart(data);
            } else if (currentEvent === "token") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: data.text, streaming: false } : m
                )
              );
            } else if (currentEvent === "done") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        content: data.reply,
                        tools: data.tool_calls,
                        provider: data.provider,
                        failover_reason: data.failover_reason,
                        usage: data.usage,
                        latency_ms: data.latency_ms,
                        streaming: false,
                      }
                    : m
                )
              );
              if (voiceOut && "speechSynthesis" in window) {
                window.speechSynthesis.cancel();
                window.speechSynthesis.speak(new SpeechSynthesisUtterance(data.reply));
              }
            } else if (currentEvent === "error") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, content: `Error: ${data.message}`, streaming: false }
                    : m
                )
              );
            }
          }
        }
      }
      const [c, o] = await Promise.all([apiFetch("/api/cart"), apiFetch("/api/orders")]);
      setCart(c);
      setOrders(o.orders || []);
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: err instanceof Error ? err.message : "Failed to contact Genie",
                streaming: false,
              }
            : m
        )
      );
    } finally {
      setSending(false);
    }
  }

  function toggleVoiceInput() {
    const SpeechRec =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert("Voice recognition is not supported in this browser.");
      return;
    }
    const rec = new (SpeechRec as new () => {
      lang: string;
      interimResults: boolean;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    })();
    rec.lang = voiceLang;
    rec.interimResults = true;
    setVoiceStatus(null);
    setListening(true);
    let captured = "";
    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const transcript = last[0].transcript.trim();
      captured = transcript;
      setInput(transcript);
      if (last.isFinal) {
        if (!transcript || transcript.length < 2) {
          setVoiceStatus("Didn't catch that — try again");
          return;
        }
        sendMessage(transcript);
      }
    };
    rec.onerror = () => {
      setVoiceStatus("Didn't catch that — try again");
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      if (!captured) {
        setVoiceStatus("Didn't catch that — try again");
      }
    };
    rec.start();
  }

  async function zeroClickUsual() {
    if (!nudge?.dish_id) return;
    try {
      const updatedCart = await apiFetch("/api/cart/items", {
        method: "POST",
        body: JSON.stringify({ dish_id: nudge.dish_id, quantity: 1, clear_existing: true }),
      });
      setCart(updatedCart);
      const preview = await apiFetch("/api/orders/preview", { method: "POST" });
      setMessages((prev) => [
        ...prev,
        { id: `u_${Date.now()}`, role: "user", content: nudge.label },
        {
          id: `a_${Date.now()}`,
          role: "assistant",
          content: `Loaded your usual ${nudge.dish_name} into the cart! Review and tap Confirm & Pay below.`,
          tools: [
            {
              name: "preview_order",
              args: {},
              result: preview,
              isError: false,
              duration_ms: 12,
            },
          ],
        },
      ]);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Could not load usual");
    }
  }

  async function quickAddDish(dishId: string) {
    try {
      const updated = await apiFetch("/api/cart/items", {
        method: "POST",
        body: JSON.stringify({ dish_id: dishId, quantity: 1 }),
      });
      setCart(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not add dish";
      if (msg.toLowerCase().includes("another restaurant")) {
        const updated = await apiFetch("/api/cart/items", {
          method: "POST",
          body: JSON.stringify({ dish_id: dishId, quantity: 1, clear_existing: true }),
        });
        setCart(updated);
      } else {
        alert(msg);
      }
    }
  }

  async function previewAndOrderFromCart() {
    try {
      const preview: PreviewOrderCard = await apiFetch("/api/orders/preview", { method: "POST" });
      if (preview.requires_high_value_confirmation) {
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: "assistant",
            content: `Your order total is ₹${preview.total} (above ₹2,000). Please confirm below to place it.`,
            tools: [{ name: "preview_order", args: {}, result: preview, isError: false, duration_ms: 10 }],
          },
        ]);
        return;
      }
      await confirmAndPay(preview.confirmation_id, false);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Checkout failed");
    }
  }

  async function confirmAndPay(confirmationId: string, confirmHighValue = false) {
    if (submittingConfIds[confirmationId] || placedConfIds[confirmationId]) return;
    setSubmittingConfIds((prev) => ({ ...prev, [confirmationId]: true }));
    try {
      const order = await apiFetch("/api/orders", {
        method: "POST",
        body: JSON.stringify({ confirmation_id: confirmationId, confirm_high_value: confirmHighValue }),
      });
      setPlacedConfIds((prev) => ({ ...prev, [confirmationId]: order.id }));
      const [c, o] = await Promise.all([apiFetch("/api/cart"), apiFetch("/api/orders")]);
      setCart(c);
      setOrders(o.orders || []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not place order";
      if (msg.toLowerCase().includes("expired")) {
        try {
          const fresh = await apiFetch("/api/orders/preview", { method: "POST" });
          setRefreshedPreviews((prev) => ({ ...prev, [confirmationId]: fresh }));
        } catch {
          alert("Quote expired and cart could not be refreshed.");
        }
      } else {
        alert(msg);
      }
    } finally {
      setSubmittingConfIds((prev) => ({ ...prev, [confirmationId]: false }));
    }
  }

  async function updateCartQty(dishId: string, qty: number) {
    const updated = await apiFetch(`/api/cart/items/${dishId}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity: qty }),
    });
    setCart(updated);
  }

  async function clearCartNow() {
    const updated = await apiFetch("/api/cart", { method: "DELETE" });
    setCart(updated);
  }

  async function cancelOrderNow(orderId: string) {
    await apiFetch(`/api/orders/${orderId}/cancel`, { method: "POST" });
    const o = await apiFetch("/api/orders");
    setOrders(o.orders || []);
  }

  async function createGroupOrder() {
    try {
      const res = await apiFetch("/api/group-orders", {
        method: "POST",
        body: JSON.stringify({ restaurant_id: cart?.restaurant_id || "R001" }),
      });
      setGroupLink(`${window.location.origin}/?group=${res.group_id}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Add an item or select a restaurant first");
    }
  }

  async function loginAsPersona(persona: {
    diet: UserProfile["diet"];
    allergens: string[];
    city: string;
    budget: number;
  }) {
    setAuthError("");
    try {
      const data = await apiFetch("/api/eval/token", {
        method: "POST",
        body: JSON.stringify(persona),
      });
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Could not start demo persona");
    }
  }

  if (!token || !user) {
    const mcpEndpoint = `${window.location.origin}/mcp`;
    return (
      <div className="auth-wrap">
        <div className="auth-split">
          <section className="glass-surface auth-hero">
            {/* Peeking Genie Chef Mascot */}
            <img
              src="/avatars/genie-chef.png"
              alt="Genie Chef"
              className="genie-peek-mascot"
            />

            <div>
              <div className="brand" style={{ marginBottom: 20 }}>
                <div className="brand-badge">
                  <Sparkles size={18} />
                </div>
                <div>
                  <div>Twiggy & Genie</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500 }}>
                    AI Food Delivery • Streamable HTTP MCP
                  </div>
                </div>
              </div>

              <h1>Food ordering that respects every bite.</h1>
              <p style={{ color: "var(--muted)", fontSize: 14.5, marginTop: 12, maxWidth: 440 }}>
                Speak in English, Hinglish, or Tanglish. Enforced by code-level guardrails over
                Streamable HTTP MCP.
              </p>
            </div>

            <div className="auth-preview-card">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: "var(--accent)", letterSpacing: "0.05em", marginBottom: 5 }}>
                  LIVE GUARDRAIL PREVIEW
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#111827", marginBottom: 9 }}>
                  “Machan, spicy under ₹300, no peanuts”
                </div>
                <div className="pill-row">
                  <span className="pill green">✓ Veg Safe</span>
                  <span className="pill green">✓ Peanut-Free</span>
                  <span className="pill green">✓ SHA-256 Order Lock</span>
                </div>
              </div>
              {/* Mini Genie helper */}
              <img
                src="/avatars/genie-chef.png"
                alt="Genie"
                className="mini-genie-avatar"
              />
            </div>

            <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--muted)" }}>
              120 Restaurants • 3,000 Dishes • 0% Guardrail Violations
            </div>
          </section>

          <div className="glass-surface auth-card">
            <div>
              <div className="brand" style={{ marginBottom: 16 }}>
                <div className="brand-badge">
                  <Sparkles size={18} />
                </div>
                <div>
                  <div>Welcome back</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 400 }}>
                    Sign in or create your Twiggy profile
                  </div>
                </div>
              </div>

              <div className="auth-seg-toggle">
                <button
                  type="button"
                  className={authMode === "login" ? "active" : ""}
                  onClick={() => setAuthMode("login")}
                >
                  Log In
                </button>
                <button
                  type="button"
                  className={authMode === "signup" ? "active" : ""}
                  onClick={() => setAuthMode("signup")}
                >
                  Sign Up
                </button>
              </div>

              <form onSubmit={handleAuth}>
                {authMode === "signup" && (
                  <div className="field">
                    <label>Name</label>
                    <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
                  </div>
                )}
                <div className="field">
                  <label>Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Password</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                {authMode === "signup" && (
                  <>
                    <div className="field">
                      <label>City</label>
                      <select value={city} onChange={(e) => setCity(e.target.value)}>
                        {CITIES.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Diet</label>
                      <select
                        value={diet}
                        onChange={(e) => setDiet(e.target.value as UserProfile["diet"])}
                      >
                        <option value="veg">Vegetarian</option>
                        <option value="jain">Jain</option>
                        <option value="eggetarian">Eggetarian</option>
                        <option value="nonveg">Non-Veg</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>Default Budget (₹)</label>
                      <input
                        type="number"
                        value={budget}
                        onChange={(e) => setBudget(Number(e.target.value))}
                      />
                    </div>
                    <div className="field">
                      <label>Allergens</label>
                      <div className="pill-row">
                        {ALLERGENS.map((a) => (
                          <label key={a} className="pill" style={{ cursor: "pointer" }}>
                            <input
                              type="checkbox"
                              checked={selectedAllergens.includes(a)}
                              onChange={(e) =>
                                setSelectedAllergens((prev) =>
                                  e.target.checked ? [...prev, a] : prev.filter((x) => x !== a)
                                )
                              }
                            />
                            {a}
                          </label>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {authError && (
                  <div style={{ color: "var(--red)", fontSize: 13, marginBottom: 10 }}>{authError}</div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ width: "100%", justifyContent: "center", padding: "10px 14px" }}
                >
                  {authMode === "login" ? "Log in to Twiggy" : "Create Account"}
                </button>
              </form>

              {authMode === "login" && (
                <div style={{ marginTop: 9, fontSize: 11.5, color: "var(--muted)", textAlign: "center" }}>
                  Demo account prefilled: <code>demo@twiggy.in</code> / <code>twiggy123</code>
                </div>
              )}

              <div className="persona-divider">Or jump in with a test persona</div>
              <div className="persona-grid">
                <button
                  type="button"
                  className="persona-card"
                  onClick={() =>
                    loginAsPersona({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })
                  }
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>Veg · No Peanuts</div>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>(₹500)</div>
                  </div>
                  <img
                    src="/avatars/persona-veg.png"
                    alt="Veg No Peanuts"
                    className="persona-avatar"
                  />
                </button>

                <button
                  type="button"
                  className="persona-card"
                  onClick={() =>
                    loginAsPersona({ diet: "jain", allergens: [], city: "Bengaluru", budget: 400 })
                  }
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>Strict Jain</div>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>(₹400)</div>
                  </div>
                  <img
                    src="/avatars/persona-jain.png"
                    alt="Strict Jain"
                    className="persona-avatar"
                  />
                </button>

                <button
                  type="button"
                  className="persona-card"
                  onClick={() =>
                    loginAsPersona({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 2500 })
                  }
                >
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>Non-Veg High Budget</div>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>(₹2,500)</div>
                  </div>
                  <img
                    src="/avatars/persona-nonveg.png"
                    alt="Non-Veg High Budget"
                    className="persona-avatar"
                  />
                </button>

                <div className="persona-mcp-cell">
                  <button
                    type="button"
                    className="pill green"
                    style={{ fontSize: 11.5, cursor: "pointer", padding: "8px 12px" }}
                    title={`Click to copy MCP endpoint: ${mcpEndpoint}`}
                    onClick={() => navigator.clipboard?.writeText(mcpEndpoint)}
                  >
                    ● MCP Ready (/mcp)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeOrder =
    orders.find((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED") || orders[0];

  return (
    <div className="app-shell">
      <header className="glass-surface topbar">
        <div className="brand">
          <div className="brand-badge">
            <Sparkles size={18} />
          </div>
          <div>
            <div>Twiggy & Genie</div>
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 500 }}>
              AI food delivery · Streamable MCP
            </div>
          </div>
        </div>

        <div className="pill-row">
          <button className="pill" onClick={() => setShowProfileModal(true)}>
            {user.city} ▾
          </button>
          <button className="pill" onClick={() => setShowProfileModal(true)}>
            Diet: {user.diet}
          </button>
          <button className="pill" onClick={() => setShowProfileModal(true)}>
            Allergens: {user.allergens.length ? user.allergens.join(", ") : "none"}
          </button>
          <button className="pill" onClick={() => setShowProfileModal(true)}>
            Budget: ₹{user.budget}
          </button>
        </div>

        <div className="pill-row">
          <div className="mode-toggle" role="group" aria-label="View mode">
            <button
              className={viewMode === "customer" ? "active" : ""}
              onClick={() => setViewMode("customer")}
            >
              Customer View
            </button>
            <button
              className={viewMode === "evaluator" ? "active" : ""}
              onClick={() => setViewMode("evaluator")}
            >
              Evaluator View
            </button>
          </div>
          <button className="btn" onClick={() => setVoiceOut((v) => !v)} title="Toggle voice reply">
            {voiceOut ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>
          <button className="btn" onClick={createGroupOrder}>
            <Users size={15} /> Group Order
          </button>
          <button className="btn" onClick={() => setShowProfileModal(true)}>
            <Settings size={15} /> Profile
          </button>
          <button className="btn" onClick={logout} title="Logout">
            <LogOut size={15} />
          </button>
        </div>
      </header>

      {groupLink && (
        <div className="glass-surface group-banner">
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            Group Order link: <code>{groupLink}</code>
          </span>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            <button
              className="btn"
              style={{ padding: "3px 10px", fontSize: 11.5 }}
              onClick={() => navigator.clipboard?.writeText(groupLink)}
            >
              Copy
            </button>
            <button
              className="btn"
              style={{ padding: "3px 10px", fontSize: 11.5 }}
              onClick={() => setGroupLink(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="workspace-grid">
        <div className="left-column">
          {/* Dual Top Bento Widget */}
          <section className="glass-surface dual-bento">
            <div>
              <div className="nudge-kicker">
                <Zap size={13} /> {nudge?.slot_prefix || "LUNCH RUSH"}
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 4 }}>
                {nudge?.label || "Ask Genie for spicy, Jain, or quick dishes under your budget."}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10 }}>
                {nudge?.dish_id && (
                  <button className="btn btn-primary" onClick={zeroClickUsual}>
                    Reorder Now
                  </button>
                )}
                <button
                  style={{
                    border: "none",
                    background: "none",
                    color: "var(--accent-dark)",
                    fontSize: 12.5,
                    fontWeight: 600,
                  }}
                  onClick={() => sendMessage("Show me top open restaurants near me")}
                >
                  View Menu
                </button>
              </div>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 13 }}>Quick Picks (15–30 mins delivery)</strong>
                <button
                  style={{
                    border: "none",
                    background: "none",
                    color: "var(--accent-dark)",
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                  onClick={() => sendMessage("Show me fast delivery options under 25 minutes")}
                >
                  View All
                </button>
              </div>
              <div className="quick-picks-grid">
                {quickPicks.map((p) => (
                  <button
                    key={p.dish_id}
                    className="pick-mini"
                    onClick={() => quickAddDish(p.dish_id)}
                    title={`Add ${p.name} from ${p.restaurant_name}`}
                  >
                    <img className="food-thumb" src={getFoodThumb(p.name)} alt={p.name} />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 700,
                          fontSize: 12,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {p.name}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        ₹{p.price} · {p.eta_minutes}m
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Main Chat Panel */}
          <section className="glass-surface chat-panel">
            <div className="card-header">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Bot size={18} color="var(--accent)" />
                <div>
                  <div>Genie Ordering Assistant</div>
                  <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 400 }}>
                    Namaste! What are you craving today? · English, Hinglish & Tanglish
                  </div>
                </div>
              </div>
              <span className="pill green" style={{ fontSize: 11 }}>
                ● Connected via Streamable HTTP MCP
              </span>
            </div>

            <div className="chat-messages">
              {messages.map((m) => {
                const searchTool = m.tools?.find(
                  (t) => t.name === "search_restaurants" && !t.isError && t.result
                );
                const rawRestaurants =
                  (searchTool?.result as { restaurants?: SearchRestaurantCard[] } | undefined)
                    ?.restaurants ?? [];
                const contentLower = m.content.toLowerCase();
                const mentionedRestaurants = rawRestaurants.filter((r) =>
                  contentLower.includes(r.name.toLowerCase())
                );
                const isMixedFallback =
                  rawRestaurants.length > 0 && mentionedRestaurants.length === 0;
                const restaurants =
                  mentionedRestaurants.length > 0 ? mentionedRestaurants : rawRestaurants;
                const previewTool = [...(m.tools || [])]
                  .reverse()
                  .find((t) => t.name === "preview_order" && !t.isError && t.result);
                const preview = previewTool?.result as PreviewOrderCard | undefined;

                if (m.role === "status") {
                  return (
                    <div key={m.id} className="msg status">
                      <span className="status-dot" />
                      <span>{m.content}</span>
                    </div>
                  );
                }

                return (
                  <div key={m.id} className={`msg ${m.role}`}>
                    {m.role === "assistant" ? renderMarkdown(m.content) : <div>{m.content}</div>}
                    {m.hints && m.hints.detected_terms?.length > 0 && (
                      <div className="pill-row" style={{ marginTop: 8 }}>
                        <span className="pill accent" style={{ fontSize: 11 }}>
                          {m.hints.language_style.toUpperCase()}
                        </span>
                        {m.hints.detected_terms.map((term, idx) => (
                          <span key={idx} className="pill" style={{ fontSize: 11 }}>
                            {term}
                          </span>
                        ))}
                      </div>
                    )}

                    {isMixedFallback && (
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: "var(--muted)",
                          marginTop: 8,
                        }}
                      >
                        Popular picks across open restaurants
                      </div>
                    )}

                    {restaurants.slice(0, 4).map((r) => {
                      const d = r.sample_dishes[0];
                      if (!d) return null;
                      const hideSpice = isSweetOrBeverage(d.name, r.cuisine);
                      return (
                        <div key={r.id} className="embedded-food-card">
                          <img className="food-thumb-lg" src={getFoodThumb(d.name)} alt={d.name} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <div>
                                <div style={{ fontWeight: 700, fontSize: 14 }}>{d.name}</div>
                                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                                  {r.name} · {r.cuisine}
                                </div>
                              </div>
                              <span className="pill accent" style={{ fontSize: 11 }}>
                                ★ {r.rating}
                              </span>
                            </div>

                            <div className="pill-row" style={{ marginTop: 6 }}>
                              <span style={{ fontWeight: 700, fontSize: 13 }}>₹{d.price}</span>
                              <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                                · ⏱ ~{r.estimated_eta_minutes} mins
                              </span>
                              <span className="pill green" style={{ fontSize: 10.5, padding: "2px 8px" }}>
                                <span className={`veg-dot ${d.veg_type}`} />
                                {d.jain_friendly ? "Jain" : d.veg_type}
                              </span>
                              {user.allergens.includes("peanut") && (
                                <span className="pill" style={{ fontSize: 10.5, padding: "2px 8px" }}>
                                  Peanut-Free
                                </span>
                              )}
                              {!hideSpice && (
                                <span className="pill accent" style={{ fontSize: 10.5, padding: "2px 8px" }}>
                                  {"🌶".repeat(Math.min(d.spice_level, 3))} Spice {d.spice_level}/5
                                </span>
                              )}
                            </div>

                            <div style={{ display: "flex", gap: 8, marginTop: 9 }}>
                              <button
                                className="btn btn-primary"
                                style={{ padding: "5px 12px", fontSize: 12 }}
                                onClick={() => quickAddDish(d.id)}
                              >
                                + Add to Cart
                              </button>
                              {!hideSpice && (
                                <button
                                  className="btn"
                                  style={{ padding: "5px 12px", fontSize: 12 }}
                                  onClick={() => sendMessage(`Swap ${d.name} for something less spicy`)}
                                >
                                  Customize Spice
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {(() => {
                      if (!preview || !preview.confirmation_id) return null;
                      const activePreview = refreshedPreviews[preview.confirmation_id] || preview;
                      const placedOrderId =
                        placedConfIds[activePreview.confirmation_id] ||
                        placedConfIds[preview.confirmation_id];
                      const isExpired =
                        new Date(activePreview.expires_at).getTime() <= nowMs && !placedOrderId;
                      const isSubmitting = Boolean(submittingConfIds[activePreview.confirmation_id]);
                      return (
                        <div className={`preview-card ${placedOrderId ? "confirmed" : ""}`}>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              marginBottom: 6,
                            }}
                          >
                            <strong>Order Preview · {activePreview.restaurant_name}</strong>
                            <span className="pill accent" style={{ fontSize: 11 }}>
                              ⏱ {activePreview.estimated_eta_minutes ?? 25}m
                            </span>
                          </div>
                          {activePreview.items.map((it) => (
                            <div
                              key={it.dish_id}
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                fontSize: 12,
                                padding: "2px 0",
                              }}
                            >
                              <span>
                                {it.quantity}× {it.dish_name}
                              </span>
                              <span>₹{it.line_total}</span>
                            </div>
                          ))}
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--muted)",
                              marginTop: 6,
                              paddingTop: 6,
                              borderTop: "1px dashed var(--border-subtle)",
                            }}
                          >
                            Deliver to: {activePreview.delivery_address}
                          </div>
                          {activePreview.high_value_warning && (
                            <div style={{ fontSize: 11, color: "var(--red)", marginTop: 4 }}>
                              {activePreview.high_value_warning}
                            </div>
                          )}
                          <div style={{ marginTop: 8 }}>
                            {placedOrderId ? (
                              <button
                                className="btn"
                                disabled
                                style={{
                                  width: "100%",
                                  justifyContent: "center",
                                  background: "var(--green-soft)",
                                  borderColor: "#bbf7d0",
                                  color: "#15803d",
                                }}
                              >
                                ✓ Order Placed ({placedOrderId})
                              </button>
                            ) : isExpired ? (
                              <button
                                className="btn"
                                style={{ width: "100%", justifyContent: "center" }}
                                onClick={async () => {
                                  const fresh = await apiFetch("/api/orders/preview", { method: "POST" });
                                  setRefreshedPreviews((prev) => ({
                                    ...prev,
                                    [preview.confirmation_id]: fresh,
                                  }));
                                }}
                              >
                                Quote expired — refresh price
                              </button>
                            ) : (
                              <button
                                className="btn btn-primary"
                                style={{ width: "100%", justifyContent: "center" }}
                                disabled={isSubmitting}
                                onClick={() =>
                                  confirmAndPay(
                                    activePreview.confirmation_id,
                                    activePreview.requires_high_value_confirmation
                                  )
                                }
                              >
                                {isSubmitting
                                  ? "Placing Order..."
                                  : activePreview.requires_high_value_confirmation
                                    ? `Confirm High-Value Order & Pay ₹${activePreview.total}`
                                    : `Confirm & Pay ₹${activePreview.total}`}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {viewMode === "evaluator" && m.tools && m.tools.length > 0 && (
                      <div className="tool-trace">
                        {m.tools.map((t, i) => (
                          <details key={i} className="tool-chip">
                            <summary>
                              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <Wrench size={12} /> {t.name}
                              </span>
                              <span
                                style={{
                                  color: t.isError ? "var(--red)" : "var(--green)",
                                  fontSize: 11,
                                }}
                              >
                                {t.result === undefined
                                  ? "running..."
                                  : t.isError
                                    ? "blocked"
                                    : `${t.duration_ms ?? 0}ms`}
                              </span>
                            </summary>
                            <pre>
                              {JSON.stringify(
                                {
                                  jsonrpc: "2.0",
                                  method: "tools/call",
                                  params: { name: t.name, arguments: t.args },
                                  response: t.result,
                                },
                                null,
                                2
                              )}
                            </pre>
                          </details>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={chatEndRef} />
            </div>

            <div className="quick-prompts">
              {QUICK_PROMPTS.map((q) => (
                <button key={q} className="quick-chip" onClick={() => sendMessage(q)}>
                  {q}
                </button>
              ))}
            </div>

            {voiceStatus && (
              <div style={{ padding: "0 18px 6px", fontSize: 12, color: "var(--red)" }}>
                {voiceStatus}
              </div>
            )}

            <form
              className="chat-input-bar"
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
            >
              <select
                value={voiceLang}
                onChange={(e) => setVoiceLang(e.target.value as "en-IN" | "hi-IN" | "ta-IN")}
                title="Voice recognition language"
                style={{
                  border: "none",
                  background: "transparent",
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--muted)",
                  outline: "none",
                }}
              >
                <option value="en-IN">en-IN</option>
                <option value="hi-IN">hi-IN</option>
                <option value="ta-IN">ta-IN</option>
              </select>
              <button
                type="button"
                className={`btn ${listening ? "btn-primary" : ""}`}
                style={{ borderRadius: "999px", padding: "6px 10px" }}
                onClick={toggleVoiceInput}
                title="Voice ordering (Tanglish / Hinglish)"
              >
                {listening ? <MicOff size={15} /> : <Mic size={15} />}
              </button>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Genie to order food, tweak spice, or track your order..."
                disabled={sending}
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ borderRadius: "999px", padding: "7px 16px" }}
                disabled={sending || !input.trim()}
              >
                <Send size={14} /> Send
              </button>
            </form>
          </section>
        </div>

        {/* Right Column */}
        <aside className="side-stack">
          {viewMode === "evaluator" && (
            <EvaluatorGlassBox messages={messages} nowMs={nowMs} placedConfIds={placedConfIds} />
          )}

          <div className="glass-surface">
            <div className="card-header">
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ShoppingBag size={16} color="var(--accent)" /> Live Cart
              </span>
              {cart && cart.items.length > 0 && (
                <button className="btn" style={{ padding: "4px 8px" }} onClick={clearCartNow}>
                  <Trash2 size={13} /> Clear
                </button>
              )}
            </div>
            <div className="card-body">
              {!cart || cart.items.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--muted)" }}>
                  Your cart is empty. Ask Genie or tap a Quick Pick to add dishes!
                </div>
              ) : (
                <>
                  <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>
                    {cart.restaurant_name}
                  </div>
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="cart-item">
                      <img className="food-thumb" src={getFoodThumb(item.dish_name)} alt={item.dish_name} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{item.dish_name}</div>
                        <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          {item.quantity}× · ₹{item.unit_price}
                        </div>
                      </div>
                      <div className="qty-ctrl">
                        <button onClick={() => updateCartQty(item.dish_id, item.quantity - 1)}>-</button>
                        <span>{item.quantity}</span>
                        <button onClick={() => updateCartQty(item.dish_id, item.quantity + 1)}>+</button>
                      </div>
                    </div>
                  ))}
                  <div className="summary-row">
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal}</span>
                  </div>
                  <div className="summary-row">
                    <span>Delivery Fee</span>
                    <span>{cart.delivery_fee === 0 ? "FREE" : `₹${cart.delivery_fee}`}</span>
                  </div>
                  <div className="summary-row">
                    <span>Taxes (5%)</span>
                    <span>₹{cart.taxes}</span>
                  </div>
                  <div className="summary-row total">
                    <span>Total</span>
                    <span>₹{cart.total}</span>
                  </div>
                  {cart.estimated_eta_minutes && (
                    <div
                      style={{
                        marginTop: 8,
                        fontSize: 12,
                        color: "var(--muted)",
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                      }}
                    >
                      <Clock size={13} /> Estimated arrival: {cart.estimated_eta_minutes} mins
                    </div>
                  )}
                  <button
                    className="btn btn-primary"
                    style={{ width: "100%", justifyContent: "center", marginTop: 12, padding: "10px" }}
                    onClick={previewAndOrderFromCart}
                  >
                    Confirm & Place Order
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="glass-surface">
            <div className="card-header">
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={16} color="var(--green)" /> Live Order Tracker
              </span>
            </div>
            <div className="card-body">
              {!activeOrder ? (
                <div style={{ fontSize: 13, color: "var(--muted)" }}>No orders yet.</div>
              ) : (
                <>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 13,
                    }}
                  >
                    <strong>{activeOrder.restaurant_name}</strong>
                    <span
                      className="pill accent"
                      style={{ fontSize: 10.5, whiteSpace: "nowrap", flexShrink: 0 }}
                    >
                      {activeOrder.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 3 }}>
                    {activeOrder.id} · ₹{activeOrder.total} · ETA {activeOrder.eta_minutes}m
                  </div>
                  <div className="tracker-body">
                    <div className="stepper">
                      {ORDER_STEPS.map((step) => {
                        const curIdx = ORDER_STEPS.indexOf(activeOrder.status);
                        const idx = ORDER_STEPS.indexOf(step);
                        const cls =
                          activeOrder.status === "CANCELLED"
                            ? ""
                            : idx < curIdx
                              ? "done"
                              : idx === curIdx
                                ? "active"
                                : "";
                        return (
                          <div key={step} className={`step-item ${cls}`}>
                            <span className="dot" />
                            <span>{step.replaceAll("_", " ")}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Mini delivery route map */}
                    <svg
                      viewBox="0 0 120 110"
                      style={{
                        width: "100%",
                        height: 110,
                        borderRadius: 12,
                        background: "#eef6f2",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <path d="M0 30 H120 M0 75 H120 M35 0 V110 M85 0 V110" stroke="#d6e4dc" strokeWidth="4" />
                      <path
                        d="M25 85 C 40 60, 60 65, 92 28"
                        fill="none"
                        stroke="#ff6600"
                        strokeWidth="3"
                        strokeDasharray="4 3"
                      />
                      <circle cx="25" cy="85" r="5" fill="#16a34a" />
                      <circle cx="92" cy="28" r="7" fill="#ff6600" />
                      <circle cx="92" cy="28" r="3" fill="#ffffff" />
                    </svg>
                  </div>
                  {(activeOrder.status === "PLACED" || activeOrder.status === "ACCEPTED") && (
                    <button
                      className="btn btn-danger"
                      style={{ marginTop: 12, width: "100%", justifyContent: "center" }}
                      onClick={() => cancelOrderNow(activeOrder.id)}
                    >
                      Cancel Order
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      </div>

      {showProfileModal && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfileModal(false)}
          onSave={async (updates) => {
            const res = await apiFetch("/api/profile", {
              method: "PATCH",
              body: JSON.stringify(updates),
            });
            setUser(res.user);
            setShowProfileModal(false);
          }}
        />
      )}
    </div>
  );
}

function EvaluatorGlassBox({
  messages,
  nowMs,
  placedConfIds,
}: {
  messages: ChatMessage[];
  nowMs: number;
  placedConfIds: Record<string, string>;
}) {
  const allTools = messages.flatMap((m) => m.tools || []);
  const totalTokens = messages.reduce((s, m) => s + (m.usage?.total_tokens || 0), 0);
  const totalCost = messages.reduce((s, m) => s + (m.usage?.estimated_cost_usd || 0), 0);
  const lastLatency = [...messages].reverse().find((m) => m.latency_ms)?.latency_ms ?? 0;
  const lastProviderMsg = [...messages].reverse().find((m) => m.provider);
  const activeProvider = lastProviderMsg?.provider || "gemini";
  const isFailover = activeProvider.startsWith("groq:");

  const latestPreview = [...allTools]
    .reverse()
    .find((t) => t.name === "preview_order" && !t.isError && t.result)
    ?.result as PreviewOrderCard | undefined;

  const ttlSeconds = latestPreview
    ? Math.max(0, Math.floor((new Date(latestPreview.expires_at).getTime() - nowMs) / 1000))
    : null;

  const guardrailEvents = allTools
    .filter((t) => ["add_to_cart", "preview_order", "place_order"].includes(t.name))
    .slice(-5)
    .reverse();

  return (
    <div className="glass-box">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>Glass Box · MCP Evaluator</strong>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {isFailover ? (
            <span
              className="guardrail-badge"
              style={{ background: "rgba(255, 102, 0, 0.22)", color: "#fdba74" }}
              title={lastProviderMsg?.failover_reason || "Gemini retryable error"}
            >
              Fallback: {activeProvider}
            </span>
          ) : (
            <span style={{ fontSize: 10.5, color: "#a8a29e" }}>{activeProvider}</span>
          )}
          <span style={{ fontSize: 11, color: "#a8a29e" }}>{allTools.length} calls</span>
        </div>
      </div>

      <div className="glass-metric-grid">
        <div className="glass-metric">
          <div className="glass-metric-label">Running Cost</div>
          <div className="glass-metric-val">${totalCost.toFixed(5)}</div>
        </div>
        <div className="glass-metric">
          <div className="glass-metric-label">Tokens / Latency</div>
          <div className="glass-metric-val">
            {totalTokens} · {lastLatency}ms
          </div>
        </div>
      </div>

      <div className="glass-metric">
        <div className="glass-metric-label">Active Confirmation ID & TTL</div>
        {latestPreview ? (
          <div style={{ marginTop: 4, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <code style={{ fontSize: 11, color: "#fdba74" }}>
              {latestPreview.confirmation_id.slice(0, 18)}…
            </code>
            <span
              className={`guardrail-badge ${
                placedConfIds[latestPreview.confirmation_id]
                  ? "pass"
                  : ttlSeconds && ttlSeconds > 0
                    ? "pass"
                    : "blocked"
              }`}
            >
              {placedConfIds[latestPreview.confirmation_id]
                ? "USED"
                : `${Math.floor((ttlSeconds ?? 0) / 60)}:${String((ttlSeconds ?? 0) % 60).padStart(2, "0")}`}
            </span>
          </div>
        ) : (
          <div style={{ color: "#a8a29e", marginTop: 3 }}>No preview_order yet</div>
        )}
      </div>

      <div className="glass-metric">
        <div className="glass-metric-label" style={{ marginBottom: 6 }}>
          Guardrail Checks
        </div>
        {guardrailEvents.length === 0 ? (
          <div style={{ color: "#a8a29e" }}>No cart/checkout checks yet</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {guardrailEvents.map((ev, idx) => {
              const errCode = (ev.result as { error?: string } | undefined)?.error;
              return (
                <div
                  key={idx}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
                >
                  <span>
                    {ev.name} ({ev.duration_ms ?? 0}ms)
                  </span>
                  <span className={`guardrail-badge ${ev.isError ? "blocked" : "pass"}`}>
                    {ev.isError ? `BLOCKED: ${errCode || "ERR"}` : "PASS"}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function ProfileModal({
  user,
  onClose,
  onSave,
}: {
  user: UserProfile;
  onClose: () => void;
  onSave: (updates: Partial<UserProfile>) => Promise<void>;
}) {
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<UserProfile["diet"]>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget);

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <h3 style={{ marginTop: 0 }}>Profile & Guardrails</h3>
        <div className="field">
          <label>City</label>
          <select value={city} onChange={(e) => setCity(e.target.value)}>
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Delivery Address</label>
          <input value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <div className="field">
          <label>Diet</label>
          <select value={diet} onChange={(e) => setDiet(e.target.value as UserProfile["diet"])}>
            <option value="veg">Vegetarian</option>
            <option value="jain">Jain</option>
            <option value="eggetarian">Eggetarian</option>
            <option value="nonveg">Non-Veg</option>
          </select>
        </div>
        <div className="field">
          <label>Default Budget (₹)</label>
          <input type="number" value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
        </div>
        <div className="field">
          <label>Allergens</label>
          <div className="pill-row">
            {ALLERGENS.map((a) => (
              <label key={a} className="pill" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={allergens.includes(a)}
                  onChange={(e) =>
                    setAllergens((prev) =>
                      e.target.checked ? [...prev, a] : prev.filter((x) => x !== a)
                    )
                  }
                />
                {a}
              </label>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={() => onSave({ city, address, diet, allergens, budget })}
          >
            Save Profile
          </button>
        </div>
      </div>
    </div>
  );
}
