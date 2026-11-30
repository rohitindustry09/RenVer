import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dockerCopyIn, dockerCopyOut } from "./docker";

type Log = (line: string) => void;

/**
 * Copies the files of folders that are being saved for the first time from the container that is running now into the new
 * one, whose saved folder starts empty. Without this, the move to a saved folder would lose exactly the data it is meant to keep.
 * Problems are logged and never stop the deploy.
 */
export async function copyIntoSavedFolders(folders: { path: string }[], fromContainer: string, toContainer: string, log: Log): Promise<void> {
  for (const folder of folders) {
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "renver-adopt-"));
    try {
      log(`${folder.path} is saved for the first time: copying its current files into it.`);
      if ((await dockerCopyOut(fromContainer, folder.path, staging)) !== 0) {
        log(`Nothing to copy: ${folder.path} does not exist in the running version.`);
        continue;
      }
      const code = await dockerCopyIn(staging, toContainer, folder.path);
      log(code === 0 ? `Copied the files of ${folder.path} into the saved folder.` : `Could not copy the files into ${folder.path}.`);
    } catch (error) {
      log(`Could not copy ${folder.path}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}
