import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./showcase/showcase').then((m) => m.Showcase),
  },
  {
    path: 'apply',
    loadComponent: () => import('./form/interest-form').then((m) => m.InterestForm),
  },
];
