import { DomainException } from '../common/exceptions/domain.exception';

export class StorageException extends DomainException {
  constructor() {
    super('STORAGE_ERROR', 500, 'Object storage operation failed');
  }
}
