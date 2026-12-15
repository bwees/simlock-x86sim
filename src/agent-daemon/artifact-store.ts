import { randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const ARTIFACT_FOLDER = "artifacts";
const ID_BYTES = 16;
const PRIVATE_FOLDER_MODE = 0o700;

export interface StoredArtifact {
  readonly id: string;
  readonly path: string;
  readonly contentType: string;
  readonly tenantId: string;
}

/** Files that a remote CLI downloads once through `GET /artifacts/<id>`. */
export class ArtifactStore {
  readonly #folder: string;
  readonly #artifacts = new Map<string, StoredArtifact>();

  constructor(stateDir: string) {
    this.#folder = join(stateDir, ARTIFACT_FOLDER);
  }

  async reserve(extension: string, contentType: string, tenantId: string): Promise<StoredArtifact> {
    await mkdir(this.#folder, { mode: PRIVATE_FOLDER_MODE, recursive: true });
    const id = randomBytes(ID_BYTES).toString("hex");
    const artifact = { contentType, id, path: join(this.#folder, `${id}${extension}`), tenantId };
    this.#artifacts.set(id, artifact);
    return artifact;
  }

  take(id: string, tenantId: string | undefined): StoredArtifact | undefined {
    const artifact = this.#artifacts.get(id);
    if (artifact === undefined) return undefined;
    if (tenantId !== undefined && tenantId !== artifact.tenantId) return undefined;
    this.#artifacts.delete(id);
    return artifact;
  }

  async discard(artifact: StoredArtifact): Promise<void> {
    this.#artifacts.delete(artifact.id);
    await rm(artifact.path, { force: true });
  }

  async clear(): Promise<void> {
    await rm(this.#folder, { force: true, recursive: true });
  }
}
