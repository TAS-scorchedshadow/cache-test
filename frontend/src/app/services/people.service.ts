import { Injectable, signal, computed } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { Person, PersonFormData } from '../models/person.model';
import { ServiceCache } from './service-cache';

@Injectable({ providedIn: 'root' })
export class PeopleService {
  private readonly baseUrl = 'http://localhost:3000/people';

  readonly cache = new ServiceCache<Person>();
  private readonly rawPeople = signal<Person[]>([]);
  readonly people = computed(() => this.cache.applyToList(this.rawPeople()));

  constructor(private http: HttpClient) {}

  getAll(): Observable<Person[]> {
    return this.http.get<Person[]>(this.baseUrl).pipe(
      tap((data) => {
        this.rawPeople.set(data);
        this.cache.invalidateFromResponse(data);
      }),
    );
  }

  create(data: PersonFormData): Observable<{ message: string; person: Person }> {
    return this.http
      .post<{ message: string; person: Person }>(this.baseUrl, data)
      .pipe(tap(({ person }) => this.cache.add(person)));
  }

  update(id: string, data: PersonFormData): Observable<{ message: string; id: string }> {
    this.cache.update(id, data);
    return this.http.put<{ message: string; id: string }>(`${this.baseUrl}/${id}`, data);
  }

  delete(id: string): Observable<{ message: string; id: string }> {
    this.cache.remove(id);
    return this.http.delete<{ message: string; id: string }>(`${this.baseUrl}/${id}`);
  }
}
