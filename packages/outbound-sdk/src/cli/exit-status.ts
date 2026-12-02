// How a printed answer affects the process exit status.

import {
  field,
  isJsonArray,
  isJsonObject,
  isNumber,
  isString,
} from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import { Answer, coverageOf, valueOf } from "./envelope.ts";
import type { Printed } from "./envelope.ts";

const resultOf = (answer: Printed): Json =>
  answer instanceof Answer ? (answer.result ?? valueOf(answer)) : answer;

/** A positive finding in the structured outputs used by insights and checks. */
const hasFindings = (value: Json): boolean => {
  if (isJsonArray(value)) {
    return value.some(hasFindings);
  }

  if (!isJsonObject(value)) {
    return false;
  }

  return Object.entries(value).some(([key, child]) => {
    if (
      (key === "findings" || key === "over" || key === "dropped") &&
      ((isJsonArray(child) && child.length > 0) ||
        (isNumber(child) && child > 0))
    ) {
      return true;
    }

    if (key === "droppedFound" && isNumber(child) && child > 0) {
      return true;
    }

    return hasFindings(child);
  });
};

/** Writes the underlying failure when a renderer replaces its JSON envelope. */
export const writeRenderedFailure = (
  write: (text: string) => void,
  answer: Printed
): void => {
  if (!(answer instanceof Answer)) {
    return;
  }

  const { result, text } = answer;

  if (
    text === undefined ||
    result === undefined ||
    field(result, "ok") !== false
  ) {
    return;
  }

  const error = field(result, "error");
  const code = field(error, "code");
  const message = field(error, "message");

  if (isString(code) && isString(message)) {
    write(`${code}: ${message}`);
  }
};

/** Exit codes: errors retain their existing codes, partial answers use 3. */
export const exitCode = (answer: Printed, failOnFindings: boolean): number => {
  const result = resultOf(answer);

  if (field(result, "ok") === false) {
    return field(field(result, "error"), "code") === "InputRequired" ? 2 : 1;
  }

  if (!coverageOf(answer).complete) {
    return 3;
  }

  return failOnFindings && hasFindings(result) ? 4 : 0;
};
