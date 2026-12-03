type ProviderErrorOptions = {
  fallback: string;
  backendRestartMessage?: string;
};

function rawMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string") {
    return reason.message;
  }
  return "";
}

export function formatProviderError(reason: unknown, options: ProviderErrorOptions): string {
  const message = rawMessage(reason);
  const normalized = message.toLowerCase();

  if (normalized.includes("voices_read") || normalized.includes("permission voices")) {
    return "ElevenLabs API key needs Voices access. Enable Voices for this restricted key, then test the connection again.";
  }
  if (normalized.includes("text_to_speech") || normalized.includes("text to speech")) {
    return "ElevenLabs API key needs Text to Speech access. Enable it for this restricted key, then test the connection again.";
  }
  if (
    options.backendRestartMessage
    && (normalized.includes("expected pattern")
      || normalized.includes("expected json")
      || normalized.includes("unexpected character")
      || normalized.includes("unexpected token"))
  ) {
    return options.backendRestartMessage;
  }
  if (!message) return options.fallback;
  if (/\b(status code|http) 401\b|invalid[_ ]api[_ ]key|unauthorized/.test(normalized)) {
    return "The provider didn't accept this API key.";
  }
  if (normalized.includes("unknownissuer") || normalized.includes("invalid peer certificate")) {
    return "Couldn't connect: this network's certificate isn't trusted by Grove.";
  }
  if (normalized.includes("dns") || normalized.includes("timed out") || normalized.includes("connection refused")) {
    return "Couldn't reach the provider. Check the network and try again.";
  }

  // Provider responses can contain a full JSON error body. Keep the useful
  // prefix without rendering request ids and vendor payloads across the page.
  const withoutPayload = message.replace(/:\s*\{[\s\S]*$/, "").trim();
  return withoutPayload || options.fallback;
}
