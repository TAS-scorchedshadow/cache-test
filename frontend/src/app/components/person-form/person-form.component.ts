import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Person, PersonFormData } from '../../models/person.model';

@Component({
  selector: 'app-person-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './person-form.component.html',
  styleUrl: './person-form.component.scss',
})
export class PersonFormComponent implements OnChanges {
  @Input() editTarget: Person | null = null;
  @Output() save = new EventEmitter<PersonFormData>();
  @Output() cancel = new EventEmitter<void>();

  form: FormGroup;

  constructor(private fb: FormBuilder) {
    this.form = this.fb.group({
      firstName: ['', Validators.required],
      lastName: ['', Validators.required],
      email: ['', [Validators.required, Validators.email]],
      phone: [''],
      age: [null],
      occupation: [''],
      city: [''],
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['editTarget']) {
      if (this.editTarget) {
        this.form.patchValue(this.editTarget);
      } else {
        this.form.reset();
      }
    }
  }

  onSubmit(): void {
    if (this.form.invalid) return;
    this.save.emit(this.form.value as PersonFormData);
    this.form.reset();
  }

  onCancel(): void {
    this.form.reset();
    this.cancel.emit();
  }
}
