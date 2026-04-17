import { Component, OnInit, OnDestroy, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { interval, Subscription } from 'rxjs';
import { Person, PersonFormData } from './models/person.model';
import { PeopleService } from './services/people.service';
import { PersonCardComponent } from './components/person-card/person-card.component';
import { PersonFormComponent } from './components/person-form/person-form.component';

const POLL_INTERVAL_MS = 100_000;

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, PersonCardComponent, PersonFormComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit, OnDestroy {
  private peopleService = inject(PeopleService);
  private pollSubscription: Subscription | null = null;

  readonly people = this.peopleService.people;
  readonly cacheSnapshot = this.peopleService.cache.snapshot;

  showForm = signal(false);
  editTarget = signal<Person | null>(null);
  loading = signal(false);
  errorMessage = signal<string | null>(null);
  lastPolledAt = signal<Date | null>(null);
  pollFlash = signal(false);

  ngOnInit(): void {
    this.fetchPeople();
    this.pollSubscription = interval(POLL_INTERVAL_MS).subscribe(() => this.fetchPeople());
  }

  ngOnDestroy(): void {
    this.pollSubscription?.unsubscribe();
  }

  fetchPeople(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.peopleService.getAll().subscribe({
      next: () => {
        this.loading.set(false);
        this.lastPolledAt.set(new Date());
        this.pollFlash.set(true);
        setTimeout(() => this.pollFlash.set(false), 600);
      },
      error: () => {
        this.errorMessage.set('Could not reach the backend. Is it running on port 3000?');
        this.loading.set(false);
      },
    });
  }

  openCreateForm(): void {
    this.editTarget.set(null);
    this.showForm.set(true);
  }

  openEditForm(person: Person): void {
    this.editTarget.set(person);
    this.showForm.set(true);
  }

  closeForm(): void {
    this.showForm.set(false);
    this.editTarget.set(null);
  }

  onSave(data: PersonFormData): void {
    const target = this.editTarget();
    if (target) {
      this.onUpdate(target.id, data);
    } else {
      this.onCreate(data);
    }
    this.closeForm();
  }

  onCreate(data: PersonFormData): void {
    this.peopleService.create(data).subscribe({
      error: () => this.errorMessage.set('Failed to send create request.'),
    });
  }

  onUpdate(id: string, data: PersonFormData): void {
    this.peopleService.update(id, data).subscribe({
      error: () => {
        this.peopleService.cache.clear(id);
        this.errorMessage.set('Failed to send update request.');
      },
    });
  }

  onDelete(id: string): void {
    this.peopleService.delete(id).subscribe({
      error: () => {
        this.peopleService.cache.clear(id);
        this.errorMessage.set('Failed to send delete request.');
      },
    });
  }
}
