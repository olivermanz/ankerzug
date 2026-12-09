import { Component, input, output } from '@angular/core';
import { gameForms, type GameImportPreview } from './games';

@Component({
  selector: 'app-game-import-preview',
  templateUrl: './game-import-preview.component.html',
})
export class GameImportPreviewComponent {
  readonly preview = input.required<GameImportPreview>();
  readonly busy = input.required<boolean>();
  readonly accepted = output();
  readonly cancelled = output();
  protected readonly gameForms = gameForms;
}
