export function captureMicrophone(port: MessagePort, allowed: boolean, constraints: unknown): () => void;
export function enumerateMicrophones(port: MessagePort, allowed: boolean): Promise<void>;
