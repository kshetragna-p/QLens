/** The fixed lists and weights that shape the dataset. Weights are relative, not percent. */

export const FIRST_NAMES = ['Aarav', 'Aditi', 'Ananya', 'Arjun', 'Chen', 'Diego', 'Emma', 'Fatima', 'Hana', 'Ishaan', 'Ivan', 'Kavya', 'Liam', 'Mei', 'Meera', 'Noah', 'Olivia', 'Priya', 'Rahul', 'Rohan', 'Sofia', 'Vikram', 'Yuki', 'Zara'] as const;

export const LAST_NAMES = ['Ali', 'Brown', 'Costa', 'Das', 'Garcia', 'Gupta', 'Iyer', 'Khan', 'Kim', 'Kumar', 'Mehta', 'Nair', 'Novak', 'Patel', 'Rao', 'Reddy', 'Sharma', 'Silva', 'Singh', 'Tanaka', 'Verma', 'Wang', 'Wilson', 'Yadav'] as const;

export interface Place {
  city: string;
  country: string;
}

const place = (city: string, country: string, weight: number) => [{ city, country }, weight] as const;

/** A few large cities hold most customers, followed by a long tail. */
export const PLACES: readonly (readonly [Place, number])[] = [
  place('Mumbai', 'IN', 150), place('Delhi', 'IN', 140), place('Bengaluru', 'IN', 130),
  place('Hyderabad', 'IN', 80), place('Chennai', 'IN', 70), place('Pune', 'IN', 60),
  place('Kolkata', 'IN', 55), place('Ahmedabad', 'IN', 40), place('Jaipur', 'IN', 25),
  place('Lucknow', 'IN', 20), place('Kochi', 'IN', 15), place('Indore', 'IN', 12),
  place('Warangal', 'IN', 5), place('Singapore', 'SG', 40), place('London', 'GB', 35),
  place('New York', 'US', 35), place('Dubai', 'AE', 25), place('San Francisco', 'US', 20),
  place('Berlin', 'DE', 15), place('Tokyo', 'JP', 12), place('Sydney', 'AU', 10),
  place('Toronto', 'CA', 6),
];

export interface CategoryGroup {
  name: string;
  /** How many products fall in this group. */
  weight: number;
  /** Typical price in cents. Actual prices spread around it. */
  basePriceCents: number;
  children: [string, string, string, string];
}

export const CATEGORY_GROUPS: CategoryGroup[] = [
  { name: 'Clothing', weight: 28, basePriceCents: 1_800, children: ['Shirts', 'Trousers', 'Shoes', 'Jackets'] },
  { name: 'Electronics', weight: 20, basePriceCents: 14_000, children: ['Phones', 'Laptops', 'Headphones', 'Cameras'] },
  { name: 'Home', weight: 16, basePriceCents: 3_500, children: ['Kitchen', 'Furniture', 'Bedding', 'Lighting'] },
  { name: 'Books', weight: 14, basePriceCents: 900, children: ['Fiction', 'Textbooks', 'Comics', 'Biography'] },
  { name: 'Beauty', weight: 9, basePriceCents: 1_100, children: ['Skincare', 'Haircare', 'Fragrance', 'Makeup'] },
  { name: 'Sports', weight: 7, basePriceCents: 2_600, children: ['Cricket', 'Running', 'Cycling', 'Yoga'] },
  { name: 'Toys', weight: 4, basePriceCents: 1_500, children: ['Puzzles', 'Board games', 'Models', 'Dolls'] },
  { name: 'Garden', weight: 2, basePriceCents: 2_200, children: ['Plants', 'Tools', 'Pots', 'Seeds'] },
];

export const ADJECTIVES = ['Classic', 'Compact', 'Everyday', 'Light', 'Modern', 'Premium', 'Smart', 'Travel'] as const;

/** Orders per month from January 2024. The shop grows, and peaks before the holidays. */
export const MONTHLY_ORDERS = [
  20, 21, 23, 24, 26, 27, 28, 31, 34, 48, 58, 50,
  35, 36, 39, 41, 43, 45, 47, 52, 57, 80, 97, 84,
];

export type PaymentMethod =
  | 'upi' | 'credit_card' | 'debit_card' | 'net_banking' | 'wallet' | 'cash_on_delivery';

/** UPI and cash on delivery are Indian habits, so the method depends on the country. */
export const PAYMENT_METHODS_INDIA: readonly (readonly [PaymentMethod, number])[] = [
  ['upi', 56], ['credit_card', 14], ['debit_card', 10], ['cash_on_delivery', 10], ['net_banking', 6], ['wallet', 4],
];
export const PAYMENT_METHODS_ELSEWHERE: readonly (readonly [PaymentMethod, number])[] = [
  ['credit_card', 62], ['debit_card', 26], ['wallet', 12],
];

export const ITEMS_PER_ORDER: readonly (readonly [number, number])[] = [
  [1, 38], [2, 27], [3, 17], [4, 10], [5, 5], [8, 3],
];
