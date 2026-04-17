export interface Person {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  age: number | null;
  occupation: string;
  city: string;
}

export type PersonFormData = Omit<Person, 'id'>;
