/**
 * A cover that is being changed in the edit sheet, before Save (plan 1.6 Task 4, plan 4.1 Task 8). A narrated ebook has
 * two: its own and the audiobook's (plan 4.3 Task 8).
 */
import { NoPictureError } from '../../../core/covers/openLibrary';
import type { CoverImage } from '../../../core/sync/editStore';
import { coverLook, type CoverLook } from '../../coverLook';

/** Why the last choice came to nothing. */
export interface CoverTrouble {
  text: string;
  /** A picture to open outside Bard. */
  link?: string;
}

export const CANT_OPEN: CoverTrouble = { text: "That image can't be opened. Try a JPG or PNG." };
export const NO_PICTURE: CoverTrouble = { text: 'Open Library has no picture here. Choose another one.' };

export class CoverDraft {
  /** `kept`: as it is; `original`: Reset; else the image chosen here. */
  cover = $state.raw<'kept' | 'original' | CoverImage>('kept');
  /** An image chosen here, or the original after Reset. */
  previewed = $state.raw<{ url: string; look: CoverLook | null } | null>(null);
  preparing = $state(false);
  /** The found cover that is the cover now, and the one that is on its way. */
  pickedId = $state<number | null>(null);
  wantedId = $state<number | null>(null);
  trouble = $state.raw<CoverTrouble | null>(null);

  /** Only the last choice counts, however long an earlier one takes. */
  private choice = 0;
  private getting: AbortController | null = null;

  constructor(
    private readonly deps: {
      /** An edited one shows now. */
      isEdited(): boolean;
      /** The cover without the edit, for Reset. */
      original(): Promise<Blob | null>;
      prepare(picture: Blob): Promise<CoverImage | null>;
    },
  ) {}

  get isOriginal(): boolean {
    return this.cover === 'original' || (this.cover === 'kept' && !this.deps.isEdited());
  }

  private preview(image: Blob | null): void {
    if (this.previewed) URL.revokeObjectURL(this.previewed.url);
    if (!image) {
      this.previewed = null;
      return;
    }
    const url = URL.createObjectURL(image);
    this.previewed = { url, look: null };
    void coverLook(image).then((look) => {
      if (this.previewed?.url === url) this.previewed = { url, look };
    });
  }

  /** What was chosen before no longer counts. */
  private newChoice(): { choice: number; signal: AbortSignal } {
    this.getting?.abort();
    this.getting = new AbortController();
    this.wantedId = null;
    this.trouble = null;
    this.preparing = false;
    return { choice: ++this.choice, signal: this.getting.signal };
  }

  /** Every way to another cover. `without`: why `get` brought no picture; `unreadable`: what it brought is none. */
  async take(
    get: (signal: AbortSignal) => Promise<Blob | null>,
    without: (error: unknown) => CoverTrouble,
    unreadable = CANT_OPEN,
    foundId: number | null = null,
  ): Promise<void> {
    const { choice, signal } = this.newChoice();
    this.preparing = true;
    this.wantedId = foundId;
    let image: CoverImage | null = null;
    let trouble = unreadable;
    try {
      const picture = await get(signal);
      if (picture && choice === this.choice) image = await this.deps.prepare(picture).catch(() => null);
      else trouble = without(null);
    } catch (error) {
      trouble = without(error);
    }
    if (choice !== this.choice) return;
    this.preparing = false;
    this.wantedId = null;
    if (!image) {
      this.trouble = trouble;
      // It may have overtaken the original that Reset was loading.
      if (this.cover === 'original' && !this.previewed) await this.showOriginal(choice);
      return;
    }
    this.cover = image;
    this.pickedId = foundId;
    this.preview(new Blob([new Uint8Array(image.data)], { type: image.mime }));
  }

  /** A picture that is still on its way is called off: the form can't show why Save would have to wait. */
  callOff(): void {
    this.trouble = null; // it names the ways of the view that closes
    if (!this.preparing) return;
    const { choice } = this.newChoice();
    if (this.cover === 'original' && !this.previewed) void this.showOriginal(choice);
  }

  async reset(): Promise<void> {
    const { choice } = this.newChoice();
    this.pickedId = null;
    this.preview(null);
    this.cover = this.deps.isEdited() ? 'original' : 'kept';
    if (this.cover === 'original') await this.showOriginal(choice);
  }

  private async showOriginal(choice: number): Promise<void> {
    const image = await this.deps.original().catch(() => null);
    if (choice === this.choice) this.preview(image);
  }

  drop(): void {
    this.newChoice();
    this.preview(null);
  }
}

export const isNoPicture = (error: unknown): boolean => error instanceof NoPictureError;
