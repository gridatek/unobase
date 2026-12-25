import { Component } from '@angular/core';
import {
  ScToast,
  ScToastClose,
  ScToastIcon,
  ScToastTemplate,
  ScToastTitle,
} from '@semantic-components/ui';
import { SiCircleCheckIcon, SiOctagonXIcon, SiXIcon } from '@semantic-icons/lucide-icons';

/** How a toast looks: what was done, or why it wasn't (`ScToaster.show`). */
@Component({
  selector: 'app-toasts',
  imports: [
    ScToast,
    ScToastClose,
    ScToastIcon,
    ScToastTemplate,
    ScToastTitle,
    SiCircleCheckIcon,
    SiOctagonXIcon,
    SiXIcon,
  ],
  template: `
    <ng-template scToastTemplate let-toast label="Notifications">
      <div scToast>
        <span scToastIcon>
          @if (toast.variant === 'error') {
            <svg siOctagonXIcon></svg>
          } @else {
            <svg siCircleCheckIcon></svg>
          }
        </span>
        <div scToastTitle class="min-w-0 flex-1">{{ toast.title }}</div>
        <button scToastClose>
          <svg siXIcon></svg>
          <span class="sr-only">Close</span>
        </button>
      </div>
    </ng-template>
  `,
})
export class Toasts {}
