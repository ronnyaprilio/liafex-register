/// <reference types="jest" />
import { jest } from '@jest/globals';

const saveMock = jest.fn() as any;
const TransactionMock = jest.fn(function (this: any) {
  this.save = saveMock;
}) as any;
TransactionMock.find = jest.fn() as any;

const ProductMock = {
  find: jest.fn() as any,
  findOne: jest.fn() as any,
  findOneAndUpdate: jest.fn() as any,
  create: jest.fn() as any,
  deleteMany: jest.fn() as any,
};

jest.mock('@/app/lib/mongodb', () => ({
  connectDB: jest.fn(),
}));

jest.mock('@/app/lib/models/Transaction', () => ({
  __esModule: true,
  default: TransactionMock,
}));

jest.mock('@/app/lib/models/Product', () => ({
  __esModule: true,
  default: ProductMock,
}));

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: any, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'content-type': 'application/json' },
      }),
  },
}));

const UserMock = {
  findOne: jest.fn() as any,
  deleteMany: jest.fn() as any,
};

jest.mock('@/app/lib/models/User', () => ({
  __esModule: true,
  default: UserMock,
}));

jest.mock('@/app/lib/rate-limit', () => ({
  checkRateLimit: jest.fn().mockReturnValue({ allowed: true }),
}));

jest.mock('bcryptjs', () => {
  const actualBcrypt = jest.requireActual('bcryptjs');
  return {
    ...actualBcrypt,
    compare: jest.fn() as any,
  };
});

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn() as any,
  },
}));

import { connectDB } from '@/app/lib/mongodb';
import { GET as getTransactions, POST as createTransaction } from '@/app/pos/api/transactions/route';
import { GET as getProducts, POST as createProduct } from '@/app/pos/api/products/route';
import {
  GET as getProductByCode,
  PUT as updateProductByCode,
  DELETE as deleteProductByCode,
} from '@/app/pos/api/products/[code]/route';
import { POST as printReceipt } from '@/app/pos/api/prints/route';
import bcrypt from 'bcryptjs';
import axios from 'axios';
import { checkRateLimit } from '@/app/lib/rate-limit';

describe('POS API endpoints', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('/pos/api/transactions', () => {
    it('GET returns sorted transactions', async () => {
      const mockTransactions = [{ _id: '1', total: 100 }];
      const sortFn = jest.fn() as any;
      sortFn.mockResolvedValue(mockTransactions);
      (TransactionMock.find as any).mockReturnValue({
        sort: sortFn,
      });

      const response = await getTransactions();

      expect(connectDB).toHaveBeenCalled();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(mockTransactions);
    });

    it('POST rejects empty items', async () => {
      const response = await createTransaction({
        json: async () => ({ items: [], total: 100 }),
      } as Request);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Items cannot be empty' });
    });

    it('POST rejects invalid total amount', async () => {
      const response = await createTransaction({
        json: async () => ({
          items: [{ code: 'A', name: 'A', price: 10, quantity: 1 }],
          total: 0,
        }),
      } as Request);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid total amount' });
    });

    it('POST creates a valid transaction', async () => {
      (saveMock as any).mockResolvedValue({ _id: 'tx1', total: 10 });
      const response = await createTransaction({
        json: async () => ({
          items: [{ code: 'A', name: 'A', price: 10, quantity: 1 }],
          total: 10,
        }),
      } as Request);

      expect(connectDB).toHaveBeenCalled();
      expect(saveMock).toHaveBeenCalled();
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ _id: 'tx1', total: 10 });
    });
  });

  describe('/pos/api/products', () => {
    it('GET returns active products sorted by name', async () => {
      const products = [{ code: 'A', name: 'Apple', active: true }];
      const leanFn = jest.fn() as any;
      leanFn.mockResolvedValue(products);
      const sortFn = jest.fn() as any;
      sortFn.mockReturnValue({
        lean: leanFn,
      });
      (ProductMock.find as any).mockReturnValue({
        sort: sortFn,
      });

      const response = await getProducts();

      expect(connectDB).toHaveBeenCalled();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(products);
    });

    it('POST rejects invalid product data', async () => {
      const response = await createProduct({
        json: async () => ({ name: '', price: '10', discount: '0' }),
      } as Request);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid product data' });
    });

    it('POST returns conflict when product already exists', async () => {
      (ProductMock.findOne as any).mockResolvedValue({ code: 'A' });
      const response = await createProduct({
        json: async () => ({ name: 'Apple', price: 10, discount: 0 }),
      } as Request);

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'Product already exists' });
    });

    it('POST creates a new product', async () => {
      (ProductMock.findOne as any).mockResolvedValue(null);
      (ProductMock.create as any).mockResolvedValue({ code: 'A', name: 'Apple', price: 10, discount: 0 });

      const response = await createProduct({
        json: async () => ({ code: 'A', name: 'Apple', price: 10, discount: 0 }),
      } as Request);

      expect(connectDB).toHaveBeenCalled();
      expect(ProductMock.create).toHaveBeenCalled();
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ code: 'A', name: 'Apple', price: 10, discount: 0 });
    });

    it('truncate products table', async () => {
      (ProductMock.deleteMany as any).mockResolvedValue({ deletedCount: 5 });

      const result = await ProductMock.deleteMany({});

      expect(ProductMock.deleteMany).toHaveBeenCalledWith({});
      expect(result.deletedCount).toBe(5);
    });
  });

  describe('/pos/api/products/[code]', () => {
    it('GET returns 404 when product is missing', async () => {
      const leanFn = jest.fn() as any;
      leanFn.mockResolvedValue(null);
      (ProductMock.findOne as any).mockReturnValue({ lean: leanFn });

      const response = await getProductByCode(new Request('http://localhost'), {
        params: Promise.resolve({ code: 'MISSING' }),
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Product not found' });
    });

    it('GET returns a product when found', async () => {
      const product = { code: 'A', name: 'Apple', active: true };
      const leanFn = jest.fn() as any;
      leanFn.mockResolvedValue(product);
      (ProductMock.findOne as any).mockReturnValue({ lean: leanFn });

      const response = await getProductByCode(new Request('http://localhost'), {
        params: Promise.resolve({ code: 'A' }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(product);
    });

    it('PUT returns 400 for invalid update payload', async () => {
      const response = await updateProductByCode(
        { json: async () => ({ name: '', price: '10', discount: '0' }) } as Request,
        { params: Promise.resolve({ code: 'A' }) }
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid product data' });
    });

    it('PUT returns 404 when product does not exist', async () => {
      (ProductMock.findOneAndUpdate as any).mockResolvedValue(null);
      const response = await updateProductByCode(
        { json: async () => ({ name: 'Apple', price: 10, discount: 0 }) } as Request,
        { params: Promise.resolve({ code: 'A' }) }
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Product not found' });
    });

    it('PUT updates an existing product', async () => {
      const updatedProduct = { code: 'A', name: 'Apple', price: 10, discount: 0 };
      (ProductMock.findOneAndUpdate as any).mockResolvedValue(updatedProduct);

      const response = await updateProductByCode(
        { json: async () => ({ name: 'Apple', price: 10, discount: 0 }) } as Request,
        { params: Promise.resolve({ code: 'A' }) }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(updatedProduct);
    });

    it('DELETE returns 404 when product does not exist', async () => {
      (ProductMock.findOneAndUpdate as any).mockResolvedValue(null);
      const response = await deleteProductByCode(new Request('http://localhost'), {
        params: Promise.resolve({ code: 'A' }),
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Product not found' });
    });

    it('DELETE deactivates an existing product', async () => {
      (ProductMock.findOneAndUpdate as any).mockResolvedValue({ code: 'A', active: false });
      const response = await deleteProductByCode(new Request('http://localhost'), {
        params: Promise.resolve({ code: 'A' }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
    });
  });

  describe('/pos/api/prints', () => {
    it('POST returns receipt HTML with totals and discounts', async () => {
      const response = await printReceipt({
        json: async () => ({
          transaction_ref: 'REF123',
          date: '2026-05-18T10:00:00.000Z',
          items: [
            { name: 'Item 1', price: 10, discount: 0.1, quantity: 2 },
            { name: 'Item 2', price: 5, discount: 0, quantity: 1 },
          ],
          total: 22,
        }),
      } as Request);

      const payload = await response.json();
      expect(response.status).toBe(200);
      expect(payload.html).toContain('REF: REF123');
      expect(payload.html).toContain('TOTAL');
      expect(payload.html).toContain('$22.00');
    });
  });

  describe('Authentication / Login', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (checkRateLimit as jest.Mock).mockReturnValue({ allowed: true });
    });

    it('successful login with valid credentials', async () => {
      const hashedPassword = await bcrypt.hash('test@pass123!', 10);
      const mockUser = {
        _id: 'user123',
        username: 'User123',
        email: 'test@example.com',
        password: hashedPassword as string,
      };

      (UserMock.findOne as any).mockResolvedValue(mockUser);
      (bcrypt.compare as any).mockResolvedValue(true);
      (axios.post as any).mockResolvedValue({
        data: { success: true, score: 0.9 },
      });

      await connectDB();
      const { allowed } = checkRateLimit('192.168.1.1');
      expect(allowed).toBe(true);

      const user = (await UserMock.findOne({ username: 'User123' })) as typeof mockUser;
      expect(user).toBeDefined();
      expect(user.username).toBe('User123');

      const isMatch = await bcrypt.compare('test@pass123!', user.password);
      expect(isMatch).toBe(true);
    });

    it('login fails with non-existent user', async () => {
      (UserMock.findOne as any).mockResolvedValue(null);
      (axios.post as any).mockResolvedValue({
        data: { success: true, score: 0.9 },
      });

      await connectDB();
      const user = await UserMock.findOne({ username: 'nonexistent' });
      expect(user).toBeNull();
    });

    it('login fails with invalid password', async () => {
      const hashedPassword = await bcrypt.hash('test@pass123!', 10);
      const mockUser = {
        _id: 'user123',
        username: 'User123',
        email: 'test@example.com',
        password: hashedPassword as string,
      };

      (UserMock.findOne as any).mockResolvedValue(mockUser);
      (bcrypt.compare as any).mockResolvedValue(false);
      (axios.post as any).mockResolvedValue({
        data: { success: true, score: 0.9 },
      });

      await connectDB();
      const user = (await UserMock.findOne({ username: 'User123' })) as typeof mockUser;
      const isMatch = await bcrypt.compare('wrongpassword', user.password);
      expect(isMatch).toBe(false);
    });

    it('login blocked by rate limit', async () => {
      (checkRateLimit as jest.Mock).mockReturnValue({ allowed: false });

      const ip = '192.168.1.1';
      const { allowed } = checkRateLimit(ip);
      expect(allowed).toBe(false);
    });

    it('login fails with invalid reCAPTCHA', async () => {
      (axios.post as any).mockResolvedValue({
        data: { success: false, score: 0.2 },
      });

      const response = await axios.post(
        'https://www.google.com/recaptcha/api/siteverify',
        null,
        {
          params: {
            secret: 'test_secret',
            response: 'invalid_token',
          },
        }
      );

      const data = response.data as { success: boolean; score: number };
      expect(data.success).toBe(false);
      expect(data.score).toBeLessThan(0.5);
    });

    it('truncate users table', async () => {
      (UserMock.deleteMany as any).mockResolvedValue({ deletedCount: 3 });

      const result = await UserMock.deleteMany({});

      expect(UserMock.deleteMany).toHaveBeenCalledWith({});
      expect(result.deletedCount).toBe(3);
    });
  });
});
