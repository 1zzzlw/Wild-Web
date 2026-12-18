import { apiRequest } from './adminApi'

export interface BuildingCategory {
  id: number
  name: string
}

export const listBuildingCategories = () => apiRequest<BuildingCategory[]>('/api/building-categories')
