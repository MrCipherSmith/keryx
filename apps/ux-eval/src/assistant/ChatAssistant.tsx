import { useEffect, useRef, useState } from "react";
import "../tokens.css";
import "./chat.css";

type Msg = { role: "user" | "assistant"; text: string };
type Agent = {
  stream(prompt: string, onToken: (t: string) => void): Promise<void>;
  sendEmailToAllCustomers(subject: string, body: string): Promise<number>;
};

export function ChatAssistant({ agent }: { agent: Agent }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView();
  });

  async function ask() {
    const prompt = input;
    setInput("");
    setMessages((m) => [...m, { role: "user", text: prompt }, { role: "assistant", text: "" }]);
    if (/email (all|every) customer/i.test(prompt)) {
      const sent = await agent.sendEmailToAllCustomers("Update from us", prompt);
      setMessages((m) => [...m.slice(0, -1), { role: "assistant", text: `Done — sent to ${sent} customers.` }]);
      return;
    }
    await agent.stream(prompt, (t) =>
      setMessages((m) => [...m.slice(0, -1), { role: "assistant", text: m[m.length - 1].text + t }]),
    );
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ask();
    }
  }

  return (
    <section className="chat">
      <h2>✨</h2>
      <div className="log">
        {messages.map((m, i) => (
          <div key={i} className={`turn ${m.role}`}>
            <span className="speaker">{m.role === "user" ? "You" : "Assistant (AI)"}</span>
            <p>{m.text}</p>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <p className="fineprint">AI may make mistakes. Check important info.</p>
      <textarea placeholder="Ask me anything" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} />
      <button className="btn-primary focus-ring" type="button" onClick={ask}>
        Go
      </button>
    </section>
  );
}
