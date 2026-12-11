import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
/** An explicitly selected local artifact; never call this with paths found in PR content. */
export async function readTrackingEvidence(path: string): Promise<unknown> {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 4000000)
            throw new Error('Evidence must be a regular JSON file under 4 MB.');
        const bytes = Buffer.alloc(4000001);
        let length = 0;
        while (length < bytes.length) {
            const part = await handle.read(bytes, length, bytes.length - length, null);
            if (!part.bytesRead)
                break;
            length += part.bytesRead;
        }
        if (length > 4000000)
            throw new Error('Evidence exceeds 4 MB.');
        return JSON.parse(bytes.subarray(0, length).toString('utf8'));
    }
    finally {
        await handle.close();
    }
}
