import { DomainException } from '../common/exceptions/domain.exception';

export class QueueException extends DomainException {
  constructor() {
    super('QUEUE_ERROR', 500, 'Failed to enqueue processing job');
  }
}
