// Keeping the images and PDFs sent with Pyre Agent questions, so the
// conversation can show them again: to its owner when it is reopened, and to
// the people it is shared with. Objects go in the private pyre-agent-media
// bucket under a path nobody can guess; the path rides to the agent's audit
// hook in the <attached-files> block and is recorded with the question
// (knowledge_queries.attachments). Reads go through /api/admin/knowledge-file.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatFile } from './files';

export const CHAT_MEDIA_BUCKET = 'pyre-agent-media';

/** A stored object's name: the file's own, reduced to what a path can carry. */
function objectName(name: string): string {
  return (
    name
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^[._]+/, '')
      .slice(-140) || 'file'
  );
}

/**
 * Store each image and PDF and return the files with where they were put.
 * Best-effort: a file that could not be stored is still sent to the agent,
 * it just cannot be shown again afterwards.
 */
export async function storeChatFiles(db: SupabaseClient, files: ChatFile[]): Promise<ChatFile[]> {
  return Promise.all(
    files.map(async (file) => {
      if (!('data' in file)) return file;
      const path = `chat/${crypto.randomUUID()}/${objectName(file.name)}`;
      try {
        const bytes = Buffer.from(file.data.slice(file.data.indexOf(',') + 1), 'base64');
        const { error } = await db.storage
          .from(CHAT_MEDIA_BUCKET)
          .upload(path, bytes, { contentType: file.mediaType });
        if (error) throw new Error(error.message);
        return { ...file, path };
      } catch (error) {
        console.warn('[pyre-agent] could not keep an attached file:', error);
        return file;
      }
    })
  );
}
