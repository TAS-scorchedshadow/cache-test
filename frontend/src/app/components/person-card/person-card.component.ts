import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Person } from '../../models/person.model';
import { CacheType } from '../../services/service-cache';

@Component({
  selector: 'app-person-card',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './person-card.component.html',
  styleUrl: './person-card.component.scss',
})
export class PersonCardComponent {
  @Input() person!: Person & CacheType;
  @Output() edit = new EventEmitter<Person>();
  @Output() delete = new EventEmitter<string>();

  get isPending(): boolean {
    return this.person.cache_entry_type !== null;
  }

  get pendingLabel(): string {
    switch (this.person.cache_entry_type) {
      case 'add':    return 'Saving…';
      case 'update': return 'Updating…';
      case 'delete': return 'Deleting…';
      default:       return '';
    }
  }
}
