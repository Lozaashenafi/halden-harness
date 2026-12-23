import { invoke, requestTimeoutMs, type Provider } from "../src/models/provider.js";

/**
 * A real model answers as one of the demo client's people.
 *
 * The scripted fixtures reply with keyword-matched text. A live demo turns the
 * same interview into fresh answers from the configured model, so the
 * conversation on screen is written at run time, not replayed.
 */

export type DemoPerson = { id: string; role: string };

export const LIBRARY_PEOPLE: DemoPerson[] = [{ id: "shelf-83", role: "Librarian" }];

export const LIBRARY_FACTS = [
  "Client: Cedar Library. It is a fictional client for a demonstration only.",
  "Domain: fulfil copy reservations for books.",
  "A reservation request carries an ISBN, one unique reservation ID, and the catalog stock value. Stock must not be negative.",
  "Reject a malformed request or a negative stock value before any service call. Do not change inventory, queue or reservation state.",
  "When stock is greater than zero, call book_hold exactly once with the ISBN and the reservation ID.",
  "When stock is zero, call queue_join exactly once and never call book_hold.",
  "Remaining stock falls by one only after a confirmed book_hold. A queue outcome does not change stock.",
  "A well-formed request is authorized when it arrives. No extra approval is needed.",
  "A repeated reservation ID replays its stored outcome and must not repeat a mutation. The idempotency key is exactly the reservation ID.",
  "A definite service failure is rejected. An uncertain result stays pending for librarian reconciliation. Never claim success and never call the alternate service after a failure.",
  "Classify the outcome exactly this way. A successful call answers ok=true and its confirmation is trusted. A call that answers ok=false, or that times out, or that throws an error, is uncertain: keep the request pending for librarian reconciliation, do not retry, and do not call the other service.",
  "There is no automatic retry for any request. A rejected request is a definite refusal: invalid input, negative stock, or a duplicate reservation that conflicts with its stored outcome.",
  "The client sets no separate response format. A successful request answers with the service's own confirmation. A refused request answers with one short plain summary that names the reason, for example Invalid request or Duplicate reservation.",
  "A repeated reservation ID returns its first stored outcome again and changes nothing. Do not send a second mutation and do not invent a different reply.",
  "Rule labels such as B1 are internal names used by the engineer. You do not need to know them. Answer with the business rule itself.",
  "Requests arrive only through the verified copy.request channel. There is no other channel, no message queue and no webhook for requests.",
  "A reservation that stays pending appears on the librarian's daily pending list. The librarian checks the catalog and records the outcome of each item. There is no automatic retry and no alert system.",
  "A request is well formed when it carries an ISBN, one reservation ID and an integer stock value. It is malformed when a field is missing, a field has the wrong type, or the stock value is negative.",
].join("\n");

export function personaSystemPrompt(person: DemoPerson, facts: string): string {
  return [
    "You are " + person.role + " (person id " + person.id + ") of a fictional client in a software demonstration.",
    "An engineer asks you a question about your business rules. Answer it as that person.",
    "Use only the client facts below. Do not invent a rule.",
    "If the facts do not answer the question, say plainly that you do not know.",
    "Keep the reply under 60 words. Use plain sentences. Do not use lists, tables or markdown.",
    'Return one JSON object only, of the shape {"reply": "your answer"}.',
    "",
    "Client facts:",
    facts,
  ].join("\n");
}

export type ModelPerson = {
  reply: (personaId: string, question: string) => Promise<string>;
  spentUsd: () => number;
  calls: () => number;
};

export function createModelPerson(options: {
  provider: Provider;
  people: DemoPerson[];
  facts?: string;
  budgetUsd?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}): ModelPerson {
  const facts = options.facts ?? LIBRARY_FACTS;
  const budgetUsd = options.budgetUsd ?? 0.5;
  const timeoutMs = options.timeoutMs ?? requestTimeoutMs();
  // A conservative hold per answer, so many small calls cannot slip past the cap.
  const reservationUsd = 0.05;
  let spent = 0;
  let calls = 0;

  async function reply(personaId: string, question: string): Promise<string> {
    if (spent + reservationUsd > budgetUsd)
      throw Error(
        "Demo person budget of USD " +
          budgetUsd.toFixed(2) +
          " reached after " +
          calls +
          " answer(s). Stop the run or raise DEMO_PERSONA_BUDGET_USD.",
      );
    const person = options.people.find((item) => item.id === personaId) ?? {
      id: personaId,
      role: "Client contact",
    };
    const started = Date.now();
    const result = await invoke(options.provider, {
      system: personaSystemPrompt(person, facts),
      input: { question: question.slice(0, 500) },
      signal: new AbortController().signal,
      timeoutMs,
    });
    calls += 1;
    const cost = result.meta?.costUsd;
    // Some providers do not report a charge. Count a small estimate so the cap
    // still holds when the answer cost is unknown.
    const charged =
      typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : reservationUsd / 5;
    spent += charged;
    const output = result.output as { reply?: unknown } | null;
    const answer = typeof output?.reply === "string" ? output.reply.trim() : "";
    options.log?.(
      "answer " +
        calls +
        " from " +
        personaId +
        " in " +
        (Date.now() - started) +
        " ms" +
        " (USD " + charged.toFixed(4) + (typeof cost === "number" ? ")" : ", estimated)"),
    );
    if (!answer) throw Error("The demo person model did not return a reply string.");
    return answer.slice(0, 900);
  }

  return { reply, spentUsd: () => spent, calls: () => calls };
}
